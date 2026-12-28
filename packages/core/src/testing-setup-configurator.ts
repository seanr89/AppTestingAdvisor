import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Ecosystem, TestingSetupGapCategory } from "@ata/shared";
import { toPosixPath } from "./exclusions.js";
import {
  collectTransitiveProjectReferences,
  findNestedTestDirs,
  hasDotNetCoverageCollector,
  isDotNetTestCsproj,
  isDotNetTestSupportCsproj,
  parseCsprojProjectReferences,
  parseSlnProjectReferences,
} from "./project-layout.js";

const DEFAULT_VITEST_VERSION = "^3.2.7";
const DEFAULT_COVERLET_VERSION = "6.0.4";
const DEFAULT_TEST_SDK_VERSION = "17.12.0";
const DEFAULT_XUNIT_VERSION = "2.9.3";
const DEFAULT_XUNIT_RUNNER_VERSION = "3.1.4";
const DEFAULT_NET_TFM = "net9.0";

const SKIPPED_SCAN_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "bin",
  "obj",
  ".git",
  "TestResults",
  "coverage",
  ".dart_tool",
  ".fvm",
  "ephemeral",
  "Pods",
]);

const PLACEHOLDER_TEST_SCRIPT_PATTERNS: readonly RegExp[] = [
  /^echo\s+["']?error:\s*no test specified["']?\s*&&\s*exit\s+1$/i,
  /^echo\b[^&|;]*&&\s*exit\s+1$/i,
  /^exit\s+0$/i,
  /^true$/i,
];

export class UnsafeSetupPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeSetupPathError";
  }
}

export interface ConfigureTestingSetupInput {
  workspacePath: string;
  category: TestingSetupGapCategory;
  projectPath: string;
  projectName?: string;
  ecosystem?: Ecosystem;
  detectedEcosystems?: readonly Ecosystem[];
}

export interface ConfigureTestingSetupResult {
  applied: boolean;
  summary: string;
  createdFiles: string[];
  modifiedFiles: string[];
  nextSteps: string[];
}

interface PackageJsonRecord {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

function getCanonicalRoot(workspacePath: string): string {
  const resolved = path.resolve(workspacePath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function resolveNearestExistingRealpath(targetPath: string): string {
  let current = path.resolve(targetPath);
  const missingSegments: string[] = [];

  while (!existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    missingSegments.unshift(path.basename(current));
    current = parent;
  }

  let base = current;
  try {
    base = realpathSync(current);
  } catch {
    // Use resolved path when realpath cannot inspect it.
  }

  return missingSegments.length > 0 ? path.join(base, ...missingSegments) : base;
}

function isWithinRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Resolves a workspace-relative path and guarantees it cannot escape `workspacePath`
 * via `..` segments, absolute paths, null bytes, or symlinks.
 */
export function resolveContainedPath(workspacePath: string, relativePath: string): string {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new UnsafeSetupPathError("Project path must be a non-empty relative path.");
  }
  if (relativePath.includes("\0")) {
    throw new UnsafeSetupPathError("Project path must not contain null bytes.");
  }
  if (path.isAbsolute(relativePath) || /^[a-zA-Z]:[\\/]/.test(relativePath)) {
    throw new UnsafeSetupPathError(`Absolute paths are not allowed: ${relativePath}`);
  }

  const normalized = toPosixPath(relativePath);
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "..")) {
    throw new UnsafeSetupPathError(`Path traversal is not allowed: ${relativePath}`);
  }

  const resolvedRoot = path.resolve(workspacePath);
  const canonicalRoot = getCanonicalRoot(resolvedRoot);
  const candidate = path.resolve(resolvedRoot, normalized === "." ? "" : normalized);

  if (!isWithinRoot(candidate, resolvedRoot)) {
    throw new UnsafeSetupPathError(`Path escapes workspace root: ${relativePath}`);
  }

  const realCandidate = resolveNearestExistingRealpath(candidate);
  if (!isWithinRoot(realCandidate, canonicalRoot)) {
    throw new UnsafeSetupPathError(`Path escapes workspace root via symlink: ${relativePath}`);
  }

  return candidate;
}

function toRelPosix(workspacePath: string, absolutePath: string): string {
  const rel = path.relative(path.resolve(workspacePath), path.resolve(absolutePath));
  return rel === "" ? "." : toPosixPath(rel);
}

function readPackageJson(filePath: string): PackageJsonRecord {
  if (!existsSync(filePath)) {
    throw new Error(`package.json not found at ${filePath}`);
  }
  const raw = readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Invalid package.json object at ${filePath}`);
  }
  return parsed as PackageJsonRecord;
}

function readOptionalPackageJson(filePath: string): PackageJsonRecord | null {
  try {
    return readPackageJson(filePath);
  } catch {
    return null;
  }
}

function writePackageJson(filePath: string, pkg: PackageJsonRecord): void {
  writeFileSync(filePath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
}

function hasPackageDep(pkg: PackageJsonRecord | null, name: string): boolean {
  if (!pkg) {
    return false;
  }
  const lower = name.toLowerCase();
  for (const section of [pkg.dependencies, pkg.devDependencies]) {
    if (typeof section === "object" && section !== null && !Array.isArray(section)) {
      if (Object.keys(section).some((key) => key.toLowerCase() === lower)) {
        return true;
      }
    }
  }
  return false;
}

function anyScriptMatches(pkg: PackageJsonRecord | null, pattern: RegExp): boolean {
  if (!pkg || typeof pkg.scripts !== "object" || pkg.scripts === null) {
    return false;
  }
  return Object.values(pkg.scripts).some(
    (value) => typeof value === "string" && pattern.test(value),
  );
}

function isPlaceholderScript(script: string | undefined): boolean {
  if (!script) {
    return false;
  }
  const normalized = script.trim().replace(/\s+/g, " ");
  if (normalized.length === 0) {
    return false;
  }
  return PLACEHOLDER_TEST_SCRIPT_PATTERNS.some((pattern) => pattern.test(normalized));
}

function ensureDevDependency(pkg: PackageJsonRecord, name: string, version: string): boolean {
  if (hasPackageDep(pkg, name)) {
    return false;
  }
  if (
    typeof pkg.devDependencies !== "object" ||
    pkg.devDependencies === null ||
    Array.isArray(pkg.devDependencies)
  ) {
    pkg.devDependencies = {};
  }
  pkg.devDependencies[name] = version;
  return true;
}

function ensureScripts(pkg: PackageJsonRecord): Record<string, string> {
  if (typeof pkg.scripts !== "object" || pkg.scripts === null || Array.isArray(pkg.scripts)) {
    pkg.scripts = {};
  }
  return pkg.scripts;
}

function collectContextPackages(workspacePath: string, projectDir: string): PackageJsonRecord[] {
  const packages: PackageJsonRecord[] = [];
  const seen = new Set<string>();
  const resolvedRoot = path.resolve(workspacePath);
  const resolvedProject = path.resolve(projectDir);

  const addIfPresent = (dir: string): void => {
    const pkgPath = path.join(dir, "package.json");
    if (seen.has(pkgPath)) {
      return;
    }
    seen.add(pkgPath);
    const pkg = readOptionalPackageJson(pkgPath);
    if (pkg) {
      packages.push(pkg);
    }
  };

  let current = path.dirname(resolvedProject);
  while (current === resolvedRoot || current.startsWith(`${resolvedRoot}${path.sep}`)) {
    addIfPresent(current);
    if (current === resolvedRoot) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  for (const nestedTestDir of findNestedTestDirs(resolvedProject)) {
    addIfPresent(nestedTestDir);
  }

  return packages;
}

function hasAnyKnownRunner(
  pkg: PackageJsonRecord,
  contextPkgs: readonly PackageJsonRecord[],
): "jest" | "mocha" | "vitest" | "node-test" | null {
  const allPkgs = [pkg, ...contextPkgs];
  if (allPkgs.some((p) => hasPackageDep(p, "vitest"))) {
    return "vitest";
  }
  if (allPkgs.some((p) => hasPackageDep(p, "jest"))) {
    return "jest";
  }
  if (allPkgs.some((p) => hasPackageDep(p, "mocha"))) {
    return "mocha";
  }
  if (allPkgs.some((p) => anyScriptMatches(p, /\bnode\s+(?:--[\w-]+\s+)*--test\b/i))) {
    return "node-test";
  }
  return null;
}

function detectPackageManagerCommand(workspacePath: string): "pnpm" | "yarn" | "bun" | "npm" {
  if (existsSync(path.join(workspacePath, "pnpm-lock.yaml"))) {
    return "pnpm";
  }
  if (existsSync(path.join(workspacePath, "yarn.lock"))) {
    return "yarn";
  }
  if (
    existsSync(path.join(workspacePath, "bun.lock")) ||
    existsSync(path.join(workspacePath, "bun.lockb"))
  ) {
    return "bun";
  }
  return "npm";
}

function formatInstallHint(pm: "pnpm" | "yarn" | "bun" | "npm"): string {
  switch (pm) {
    case "pnpm":
      return "Run `pnpm install` to install added devDependencies.";
    case "yarn":
      return "Run `yarn install` to install added devDependencies.";
    case "bun":
      return "Run `bun install` to install added devDependencies.";
    default:
      return "Run `npm install` to install added devDependencies.";
  }
}

function findFilesRecursive(dir: string, predicate: (absPath: string) => boolean): string[] {
  const results: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_SCAN_DIRS.has(entry.name)) {
        results.push(...findFilesRecursive(fullPath, predicate));
      }
    } else if (entry.isFile() && predicate(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

function configureNodeTestScript(input: ConfigureTestingSetupInput): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const pkgPath = path.join(projectDir, "package.json");
  const contextPkgs = collectContextPackages(input.workspacePath, projectDir);
  const pkg = readPackageJson(pkgPath);
  const scripts = ensureScripts(pkg);

  const detectedRunner = hasAnyKnownRunner(pkg, contextPkgs);
  let testCmd = "vitest run";
  let addedVitest = false;

  if (detectedRunner === "jest") {
    testCmd = "jest";
  } else if (detectedRunner === "mocha") {
    testCmd = "mocha";
  } else if (detectedRunner === "node-test") {
    testCmd = "node --test";
  } else {
    testCmd = "vitest run";
    if (!hasPackageDep(pkg, "vitest") && !contextPkgs.some((p) => hasPackageDep(p, "vitest"))) {
      addedVitest = ensureDevDependency(pkg, "vitest", DEFAULT_VITEST_VERSION);
    }
  }

  scripts.test = testCmd;
  writePackageJson(pkgPath, pkg);

  const relPkg = toRelPosix(input.workspacePath, pkgPath);
  const nextSteps: string[] = [];
  if (addedVitest) {
    nextSteps.push(formatInstallHint(detectPackageManagerCommand(input.workspacePath)));
  }
  nextSteps.push(`Run \`${testCmd}\` to verify tests execute.`);

  return {
    applied: true,
    summary: `Configured scripts.test as "${testCmd}" in ${relPkg}.`,
    createdFiles: [],
    modifiedFiles: [relPkg],
    nextSteps,
  };
}

function configureNodeTestRunner(input: ConfigureTestingSetupInput): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const pkgPath = path.join(projectDir, "package.json");
  const pkg = readPackageJson(pkgPath);

  const addedDep = ensureDevDependency(pkg, "vitest", DEFAULT_VITEST_VERSION);
  const scripts = ensureScripts(pkg);
  let updatedScript = false;
  if (!scripts.test || scripts.test.trim().length === 0 || isPlaceholderScript(scripts.test)) {
    scripts.test = "vitest run";
    updatedScript = true;
  }

  writePackageJson(pkgPath, pkg);

  const relPkg = toRelPosix(input.workspacePath, pkgPath);
  const pm = detectPackageManagerCommand(input.workspacePath);
  const details: string[] = [];
  if (addedDep) {
    details.push(`added "vitest": "${DEFAULT_VITEST_VERSION}" to devDependencies`);
  }
  if (updatedScript) {
    details.push('set scripts.test to "vitest run"');
  }

  return {
    applied: addedDep || updatedScript,
    summary: `Configured Vitest runner in ${relPkg}${details.length > 0 ? ` (${details.join(", ")})` : ""}.`,
    createdFiles: [],
    modifiedFiles: [relPkg],
    nextSteps: [formatInstallHint(pm), 'Run `"vitest run"` once dependencies are installed.'],
  };
}

function configureNodeTestFiles(input: ConfigureTestingSetupInput): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const pkg = readOptionalPackageJson(path.join(projectDir, "package.json"));
  const contextPkgs = collectContextPackages(input.workspacePath, projectDir);

  const nestedTestDirs = findNestedTestDirs(projectDir);
  const srcDir = path.join(projectDir, "src");
  const targetDir =
    nestedTestDirs[0] ??
    (existsSync(srcDir) && statSync(srcDir).isDirectory() ? srcDir : projectDir);
  mkdirSync(targetDir, { recursive: true });

  const hasTsConfig =
    existsSync(path.join(projectDir, "tsconfig.json")) ||
    existsSync(path.join(targetDir, "tsconfig.json"));
  const hasTsFiles =
    hasTsConfig ||
    findFilesRecursive(targetDir, (f) => /\.(?:ts|tsx|mts|cts)$/i.test(f)).length > 0 ||
    findFilesRecursive(projectDir, (f) => /\.(?:ts|tsx|mts|cts)$/i.test(f)).length > 0;
  const ext = hasTsFiles ? "ts" : "js";

  let fileName = `smoke.test.${ext}`;
  let targetPath = path.join(targetDir, fileName);
  let counter = 1;
  while (existsSync(targetPath)) {
    fileName = `smoke.${counter}.test.${ext}`;
    targetPath = path.join(targetDir, fileName);
    counter += 1;
  }

  const runner = hasAnyKnownRunner(pkg ?? {}, contextPkgs);
  let content: string;
  if (runner === "jest") {
    content = [
      'describe("smoke test", () => {',
      '  it("verifies test runner execution", () => {',
      "    expect(true).toBe(true);",
      "  });",
      "});",
      "",
    ].join("\n");
  } else if (runner === "node-test") {
    content = [
      'import assert from "node:assert/strict";',
      'import { describe, it } from "node:test";',
      "",
      'describe("smoke test", () => {',
      '  it("verifies test runner execution", () => {',
      "    assert.equal(true, true);",
      "  });",
      "});",
      "",
    ].join("\n");
  } else {
    content = [
      'import { describe, expect, it } from "vitest";',
      "",
      'describe("smoke test", () => {',
      '  it("verifies test runner execution", () => {',
      "    expect(true).toBe(true);",
      "  });",
      "});",
      "",
    ].join("\n");
  }

  writeFileSync(targetPath, content, "utf8");
  const relFile = toRelPosix(input.workspacePath, targetPath);

  return {
    applied: true,
    summary: `Created starter test file ${relFile}.`,
    createdFiles: [relFile],
    modifiedFiles: [],
    nextSteps: [
      `Replace the placeholder assertion in ${relFile} with tests covering your core modules and error paths.`,
    ],
  };
}

function configureNodeCoverage(input: ConfigureTestingSetupInput): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const pkgPath = path.join(projectDir, "package.json");
  const contextPkgs = collectContextPackages(input.workspacePath, projectDir);
  const pkg = readPackageJson(pkgPath);
  const scripts = ensureScripts(pkg);

  const runner = hasAnyKnownRunner(pkg, contextPkgs);
  const nextSteps: string[] = [];
  let coverageCmd: string;

  if (runner === "jest") {
    coverageCmd = "jest --coverage";
    scripts["test:coverage"] = coverageCmd;
  } else if (runner === "node-test") {
    coverageCmd = "node --test --experimental-test-coverage";
    scripts["test:coverage"] = coverageCmd;
  } else {
    coverageCmd = "vitest run --coverage";
    scripts["test:coverage"] = coverageCmd;
    const addedCov = ensureDevDependency(pkg, "@vitest/coverage-v8", DEFAULT_VITEST_VERSION);
    let addedVitest = false;
    if (!hasPackageDep(pkg, "vitest") && !contextPkgs.some((p) => hasPackageDep(p, "vitest"))) {
      addedVitest = ensureDevDependency(pkg, "vitest", DEFAULT_VITEST_VERSION);
    }
    if (addedCov || addedVitest) {
      nextSteps.push(formatInstallHint(detectPackageManagerCommand(input.workspacePath)));
    }
  }

  writePackageJson(pkgPath, pkg);
  const relPkg = toRelPosix(input.workspacePath, pkgPath);
  nextSteps.push(`Run \`${coverageCmd}\` to generate a coverage report.`);

  return {
    applied: true,
    summary: `Configured coverage script ("${coverageCmd}") in ${relPkg}.`,
    createdFiles: [],
    modifiedFiles: [relPkg],
    nextSteps,
  };
}

function extractTargetFramework(xml: string): string {
  const single = /<TargetFramework>\s*([^<\s]+)\s*<\/TargetFramework>/i.exec(xml);
  if (single?.[1]) {
    return single[1];
  }
  const multi = /<TargetFrameworks>\s*([^<;\s]+)/i.exec(xml);
  if (multi?.[1]) {
    return multi[1];
  }
  return DEFAULT_NET_TFM;
}

function configureDotNetTestProject(
  input: ConfigureTestingSetupInput,
): ConfigureTestingSetupResult {
  const groupDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const allCsprojs = findFilesRecursive(groupDir, (f) => f.toLowerCase().endsWith(".csproj"));

  const prodCsproj = allCsprojs.find((csprojPath) => {
    const xml = readFileSync(csprojPath, "utf8");
    const relPath = toRelPosix(input.workspacePath, csprojPath);
    return !isDotNetTestCsproj(csprojPath, xml) && !isDotNetTestSupportCsproj(relPath, xml);
  });

  if (!prodCsproj) {
    throw new Error(`No production .csproj found under "${input.projectPath}".`);
  }

  const prodXml = readFileSync(prodCsproj, "utf8");
  const tfm = extractTargetFramework(prodXml);
  const prodName = path.basename(prodCsproj, ".csproj");
  const testProjectName = `${prodName}.Tests`;

  const testsDir = path.join(groupDir, "tests");
  const testDir = path.join(groupDir, "test");
  const srcDir = path.join(groupDir, "src");
  const testProjectDir =
    existsSync(testsDir) && statSync(testsDir).isDirectory()
      ? path.join(testsDir, testProjectName)
      : existsSync(testDir) && statSync(testDir).isDirectory()
        ? path.join(testDir, testProjectName)
        : existsSync(srcDir) && statSync(srcDir).isDirectory()
          ? path.join(testsDir, testProjectName)
          : path.join(groupDir, testProjectName);
  mkdirSync(testProjectDir, { recursive: true });

  const testCsprojPath = path.join(testProjectDir, `${testProjectName}.csproj`);
  const smokeTestPath = path.join(testProjectDir, "SmokeTests.cs");

  if (existsSync(testCsprojPath)) {
    throw new Error(
      `Test project already exists at ${toRelPosix(input.workspacePath, testCsprojPath)}.`,
    );
  }

  const relProjectRef = path.relative(testProjectDir, prodCsproj).replaceAll("/", "\\");
  const safeNamespace = testProjectName.replace(/[^A-Za-z0-9_.]/g, "_");

  const csprojContent = [
    '<Project Sdk="Microsoft.NET.Sdk">',
    "  <PropertyGroup>",
    `    <TargetFramework>${tfm}</TargetFramework>`,
    "    <Nullable>enable</Nullable>",
    "    <ImplicitUsings>enable</ImplicitUsings>",
    "    <IsPackable>false</IsPackable>",
    "    <IsTestProject>true</IsTestProject>",
    "  </PropertyGroup>",
    "",
    "  <ItemGroup>",
    `    <PackageReference Include="coverlet.collector" Version="${DEFAULT_COVERLET_VERSION}">`,
    "      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>",
    "      <PrivateAssets>all</PrivateAssets>",
    "    </PackageReference>",
    `    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="${DEFAULT_TEST_SDK_VERSION}" />`,
    `    <PackageReference Include="xunit" Version="${DEFAULT_XUNIT_VERSION}" />`,
    `    <PackageReference Include="xunit.runner.visualstudio" Version="${DEFAULT_XUNIT_RUNNER_VERSION}">`,
    "      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>",
    "      <PrivateAssets>all</PrivateAssets>",
    "    </PackageReference>",
    "  </ItemGroup>",
    "",
    "  <ItemGroup>",
    '    <Using Include="Xunit" />',
    "  </ItemGroup>",
    "",
    "  <ItemGroup>",
    `    <ProjectReference Include="${relProjectRef}" />`,
    "  </ItemGroup>",
    "</Project>",
    "",
  ].join("\n");

  const smokeTestContent = [
    `namespace ${safeNamespace};`,
    "",
    "public class SmokeTests",
    "{",
    "    [Fact]",
    "    public void TestProject_IsConfigured()",
    "    {",
    "        Assert.True(true);",
    "    }",
    "}",
    "",
  ].join("\n");

  writeFileSync(testCsprojPath, csprojContent, "utf8");
  writeFileSync(smokeTestPath, smokeTestContent, "utf8");

  const createdFiles = [
    toRelPosix(input.workspacePath, testCsprojPath),
    toRelPosix(input.workspacePath, smokeTestPath),
  ];

  const slnFile = readdirSync(groupDir).find((name) => name.endsWith(".sln"));
  const nextSteps = slnFile
    ? [
        `Run \`dotnet sln ${slnFile} add ${createdFiles[0]}\` to include it in the solution.`,
        'Run `dotnet test --collect:"XPlat Code Coverage"` to verify tests and generate coverage.',
      ]
    : ['Run `dotnet test --collect:"XPlat Code Coverage"` to verify tests and generate coverage.'];

  return {
    applied: true,
    summary: `Scaffolded xUnit + Coverlet test project ${createdFiles[0]}.`,
    createdFiles,
    modifiedFiles: [],
    nextSteps,
  };
}

function findTargetDotNetTestCsproj(workspacePath: string, groupDir: string): string | null {
  const localCsprojs = findFilesRecursive(groupDir, (f) => f.toLowerCase().endsWith(".csproj"));
  const localTests = localCsprojs
    .map((csprojPath) => ({ path: csprojPath, xml: readFileSync(csprojPath, "utf8") }))
    .filter((entry) => isDotNetTestCsproj(entry.path, entry.xml));

  if (localTests.length > 0) {
    return (
      localTests.find((entry) => !hasDotNetCoverageCollector(entry.xml))?.path ??
      localTests[0]?.path ??
      null
    );
  }

  // Fallback: locate cross-directory test projects referencing production projects in `groupDir`
  // or listed in a `.sln` located inside `groupDir`.
  const resolvedRoot = path.resolve(workspacePath);
  const workspaceCsprojs = findFilesRecursive(resolvedRoot, (f) =>
    f.toLowerCase().endsWith(".csproj"),
  );
  const refGraph = new Map<string, string[]>();
  const csprojInfos = workspaceCsprojs.map((absPath) => {
    const relPath = toRelPosix(resolvedRoot, absPath);
    const xml = readFileSync(absPath, "utf8");
    refGraph.set(relPath, parseCsprojProjectReferences(relPath, xml));
    return {
      absPath,
      relPath,
      xml,
      isTest: isDotNetTestCsproj(absPath, xml),
      isSupport: isDotNetTestSupportCsproj(relPath, xml),
    };
  });

  const targetProdLower = new Set<string>();
  for (const info of csprojInfos) {
    const relToGroup = path.relative(path.resolve(groupDir), path.resolve(info.absPath));
    const inGroup =
      relToGroup === "" || (!relToGroup.startsWith("..") && !path.isAbsolute(relToGroup));
    if (inGroup && !info.isTest && !info.isSupport) {
      targetProdLower.add(info.relPath.toLowerCase());
    }
  }

  const groupSlns = findFilesRecursive(groupDir, (f) => f.toLowerCase().endsWith(".sln"));
  const slnMemberLower = new Set<string>();
  for (const slnPath of groupSlns) {
    const relSln = toRelPosix(resolvedRoot, slnPath);
    const slnContent = readFileSync(slnPath, "utf8");
    for (const member of parseSlnProjectReferences(relSln, slnContent)) {
      slnMemberLower.add(member.toLowerCase());
    }
  }

  const linkedTests = csprojInfos.filter((info) => {
    if (!info.isTest) {
      return false;
    }
    if (slnMemberLower.has(info.relPath.toLowerCase())) {
      return true;
    }
    const transitive = collectTransitiveProjectReferences(info.relPath, refGraph);
    for (const ref of transitive) {
      if (targetProdLower.has(ref.toLowerCase())) {
        return true;
      }
    }
    return false;
  });

  if (linkedTests.length === 0) {
    return null;
  }

  return (
    linkedTests.find((entry) => !hasDotNetCoverageCollector(entry.xml))?.absPath ??
    linkedTests[0]?.absPath ??
    null
  );
}

function configureDotNetCoverageCollector(
  input: ConfigureTestingSetupInput,
): ConfigureTestingSetupResult {
  const groupDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const testCsproj = findTargetDotNetTestCsproj(input.workspacePath, groupDir);

  if (!testCsproj) {
    throw new Error(`No .NET test project (.csproj) found under "${input.projectPath}".`);
  }

  const xml = readFileSync(testCsproj, "utf8");
  const relCsproj = toRelPosix(input.workspacePath, testCsproj);
  if (hasDotNetCoverageCollector(xml)) {
    return {
      applied: false,
      summary: `${relCsproj} already references a coverage collector package.`,
      createdFiles: [],
      modifiedFiles: [],
      nextSteps: ['Run `dotnet test --collect:"XPlat Code Coverage"` to generate coverage.'],
    };
  }

  const snippet = [
    `    <PackageReference Include="coverlet.collector" Version="${DEFAULT_COVERLET_VERSION}">`,
    "      <IncludeAssets>runtime; build; native; contentfiles; analyzers; buildtransitive</IncludeAssets>",
    "      <PrivateAssets>all</PrivateAssets>",
    "    </PackageReference>",
  ].join("\n");

  let updatedXml: string;
  const itemGroupMatch =
    /<ItemGroup\b[^>]*>(?:(?!<\/ItemGroup>)[\s\S])*<PackageReference\b[\s\S]*?<\/ItemGroup>/i.exec(
      xml,
    );
  if (itemGroupMatch && itemGroupMatch.index !== undefined) {
    const matchedBlock = itemGroupMatch[0];
    const insertAt = itemGroupMatch.index + matchedBlock.lastIndexOf("</ItemGroup>");
    updatedXml = `${xml.slice(0, insertAt)}${snippet}\n  ${xml.slice(insertAt)}`;
  } else {
    const closeProjectIdx = xml.lastIndexOf("</Project>");
    if (closeProjectIdx === -1) {
      throw new Error(`Malformed .csproj file (missing </Project>): ${relCsproj}`);
    }
    const newGroup = `\n  <ItemGroup>\n${snippet}\n  </ItemGroup>\n`;
    updatedXml = `${xml.slice(0, closeProjectIdx)}${newGroup}${xml.slice(closeProjectIdx)}`;
  }

  writeFileSync(testCsproj, updatedXml, "utf8");

  return {
    applied: true,
    summary: `Added coverlet.collector (${DEFAULT_COVERLET_VERSION}) to ${relCsproj}.`,
    createdFiles: [],
    modifiedFiles: [relCsproj],
    nextSteps: [
      `Run \`dotnet restore ${relCsproj}\` and \`dotnet test --collect:"XPlat Code Coverage"\`.`,
    ],
  };
}

function isPubspecFlutter(content: string): boolean {
  return (
    /^\s*sdk\s*:\s*["']?flutter["']?\s*$/m.test(content) ||
    /^flutter\s*:/m.test(content) ||
    /^\s*flutter_test\s*:/m.test(content)
  );
}

function configureDartTestDependency(
  input: ConfigureTestingSetupInput,
): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const pubspecPath = path.join(projectDir, "pubspec.yaml");
  if (!existsSync(pubspecPath)) {
    throw new Error(`pubspec.yaml not found at ${pubspecPath}`);
  }
  const content = readFileSync(pubspecPath, "utf8");
  const isFlutter = isPubspecFlutter(content);
  const depName = isFlutter ? "flutter_test" : "test";
  const relPubspec = toRelPosix(input.workspacePath, pubspecPath);

  const devDepsRe = /^dev_dependencies\s*:\s*\r?\n((?:[ \t]+.*|\r?\n)*)/m;
  const existingBlock = devDepsRe.exec(content);
  if (existingBlock && new RegExp(`^[ \\t]+${depName}\\s*:`, "m").test(existingBlock[1] ?? "")) {
    return {
      applied: false,
      summary: `${relPubspec} already declares ${depName} in dev_dependencies.`,
      createdFiles: [],
      modifiedFiles: [],
      nextSteps: [isFlutter ? "Run `flutter pub get`." : "Run `dart pub get`."],
    };
  }

  const entry = isFlutter ? "  flutter_test:\n    sdk: flutter\n" : "  test: ^1.25.0\n";
  let updated: string;
  if (existingBlock && existingBlock.index !== undefined) {
    const insertAt = existingBlock.index + existingBlock[0].indexOf("\n") + 1;
    updated = `${content.slice(0, insertAt)}${entry}${content.slice(insertAt)}`;
  } else {
    const separator = content.endsWith("\n") ? "\n" : "\n\n";
    updated = `${content}${separator}dev_dependencies:\n${entry}`;
  }

  writeFileSync(pubspecPath, updated, "utf8");
  return {
    applied: true,
    summary: `Added ${depName} to dev_dependencies in ${relPubspec}.`,
    createdFiles: [],
    modifiedFiles: [relPubspec],
    nextSteps: [
      isFlutter
        ? "Run `flutter pub get` and `flutter test --coverage`."
        : "Run `dart pub get` and `dart test --coverage=coverage`.",
    ],
  };
}

function configureDartAnalysisOptions(
  input: ConfigureTestingSetupInput,
): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const analysisPath = path.join(projectDir, "analysis_options.yaml");
  const relPath = toRelPosix(input.workspacePath, analysisPath);
  if (existsSync(analysisPath)) {
    return {
      applied: false,
      summary: `${relPath} already exists.`,
      createdFiles: [],
      modifiedFiles: [],
      nextSteps: ["Run `dart analyze` or `flutter analyze`."],
    };
  }

  const pubspecPath = path.join(projectDir, "pubspec.yaml");
  const pubspecContent = existsSync(pubspecPath) ? readFileSync(pubspecPath, "utf8") : "";
  const isFlutter = isPubspecFlutter(pubspecContent);
  const content = isFlutter
    ? "include: package:flutter_lints/flutter.yaml\n\nlinter:\n  rules:\n    avoid_print: true\n"
    : "include: package:lints/recommended.yaml\n\nlinter:\n  rules:\n    avoid_print: true\n";

  writeFileSync(analysisPath, content, "utf8");
  return {
    applied: true,
    summary: `Created ${relPath}.`,
    createdFiles: [relPath],
    modifiedFiles: [],
    nextSteps: [
      isFlutter
        ? "Ensure `flutter_lints` is in dev_dependencies and run `flutter analyze`."
        : "Ensure `lints` is in dev_dependencies and run `dart analyze`.",
    ],
  };
}

function configureDartTestFiles(input: ConfigureTestingSetupInput): ConfigureTestingSetupResult {
  const projectDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const pubspecPath = path.join(projectDir, "pubspec.yaml");
  const pubspecContent = existsSync(pubspecPath) ? readFileSync(pubspecPath, "utf8") : "";
  const isFlutter = isPubspecFlutter(pubspecContent);

  const testDir = path.join(projectDir, "test");
  mkdirSync(testDir, { recursive: true });
  let fileName = "smoke_test.dart";
  let targetPath = path.join(testDir, fileName);
  let counter = 1;
  while (existsSync(targetPath)) {
    fileName = `smoke_${counter}_test.dart`;
    targetPath = path.join(testDir, fileName);
    counter += 1;
  }

  const importLine = isFlutter
    ? "import 'package:flutter_test/flutter_test.dart';"
    : "import 'package:test/test.dart';";
  const content = [
    importLine,
    "",
    "void main() {",
    "  test('smoke test verifies test runner execution', () {",
    "    expect(true, isTrue);",
    "  });",
    "}",
    "",
  ].join("\n");

  writeFileSync(targetPath, content, "utf8");
  const relFile = toRelPosix(input.workspacePath, targetPath);
  return {
    applied: true,
    summary: `Created starter Dart test file ${relFile}.`,
    createdFiles: [relFile],
    modifiedFiles: [],
    nextSteps: [
      `Replace the placeholder assertion in ${relFile} with tests covering your lib/ modules.`,
    ],
  };
}

function configureCiWorkflow(input: ConfigureTestingSetupInput): ConfigureTestingSetupResult {
  const resolvedRoot = path.resolve(input.workspacePath);
  const workflowsDir = path.join(resolvedRoot, ".github", "workflows");
  mkdirSync(workflowsDir, { recursive: true });

  let workflowName = "test.yml";
  if (existsSync(path.join(workflowsDir, workflowName))) {
    workflowName = "ata-tests.yml";
  }
  const workflowPath = path.join(workflowsDir, workflowName);

  const ecosystems = new Set<Ecosystem>(input.detectedEcosystems ?? []);
  if (input.ecosystem) {
    ecosystems.add(input.ecosystem);
  }
  if (ecosystems.size === 0) {
    if (
      existsSync(path.join(resolvedRoot, "package.json")) ||
      findFilesRecursive(resolvedRoot, (f) => path.basename(f) === "package.json").length > 0
    ) {
      ecosystems.add("node-ts");
    }
    if (
      findFilesRecursive(resolvedRoot, (f) => f.endsWith(".sln") || f.endsWith(".csproj")).length >
      0
    ) {
      ecosystems.add("dotnet");
    }
    if (findFilesRecursive(resolvedRoot, (f) => path.basename(f) === "pubspec.yaml").length > 0) {
      ecosystems.add("flutter-dart");
    }
  }

  const lines: string[] = [
    "name: Tests",
    "",
    "on:",
    "  push:",
    "  pull_request:",
    "",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
  ];

  if (ecosystems.has("node-ts") || ecosystems.size === 0) {
    const pm = detectPackageManagerCommand(resolvedRoot);
    if (pm === "pnpm") {
      lines.push(
        "      - uses: pnpm/action-setup@v4",
        "      - uses: actions/setup-node@v4",
        "        with:",
        "          node-version: 24",
        "          cache: pnpm",
        "      - run: pnpm install --frozen-lockfile",
        "      - run: pnpm test",
      );
    } else if (pm === "yarn") {
      lines.push(
        "      - uses: actions/setup-node@v4",
        "        with:",
        "          node-version: 24",
        "          cache: yarn",
        "      - run: yarn install --frozen-lockfile",
        "      - run: yarn test",
      );
    } else if (pm === "bun") {
      lines.push(
        "      - uses: oven-sh/setup-bun@v2",
        "      - run: bun install --frozen-lockfile",
        "      - run: bun test",
      );
    } else {
      lines.push(
        "      - uses: actions/setup-node@v4",
        "        with:",
        "          node-version: 24",
        "      - run: npm install",
        "      - run: npm test",
      );
    }
  }

  if (ecosystems.has("dotnet")) {
    lines.push(
      "      - uses: actions/setup-dotnet@v4",
      "        with:",
      "          dotnet-version: 9.0.x",
      '      - run: dotnet test --collect:"XPlat Code Coverage"',
    );
  }

  if (ecosystems.has("flutter-dart")) {
    const pubspecFiles = findFilesRecursive(
      resolvedRoot,
      (f) => path.basename(f) === "pubspec.yaml",
    );
    const hasFlutter = pubspecFiles.some((filePath) => {
      try {
        return isPubspecFlutter(readFileSync(filePath, "utf8"));
      } catch {
        return false;
      }
    });
    if (hasFlutter) {
      lines.push(
        "      - uses: subosito/flutter-action@v2",
        "        with:",
        "          channel: stable",
        "      - run: flutter pub get",
        "      - run: flutter analyze",
        "      - run: flutter test --coverage",
      );
    } else {
      lines.push(
        "      - uses: dart-lang/setup-dart@v1",
        "      - run: dart pub get",
        "      - run: dart analyze",
        "      - run: dart test --coverage=coverage",
      );
    }
  }

  lines.push("");
  writeFileSync(workflowPath, lines.join("\n"), "utf8");

  const relWorkflow = toRelPosix(resolvedRoot, workflowPath);
  return {
    applied: true,
    summary: `Created GitHub Actions test workflow ${relWorkflow}.`,
    createdFiles: [relWorkflow],
    modifiedFiles: [],
    nextSteps: [`Review ${relWorkflow} and adjust versions/commands for your repository.`],
  };
}

/**
 * Safely applies a targeted, non-destructive testing setup change inside `workspacePath`
 * for a detected {@link TestingSetupGapCategory}.
 */
export function configureTestingSetup(
  input: ConfigureTestingSetupInput,
): ConfigureTestingSetupResult {
  switch (input.category) {
    case "missing-test-script":
    case "placeholder-test-script":
      return configureNodeTestScript(input);
    case "missing-test-runner":
      return configureNodeTestRunner(input);
    case "missing-test-files":
      return input.ecosystem === "flutter-dart"
        ? configureDartTestFiles(input)
        : configureNodeTestFiles(input);
    case "missing-coverage-config":
      return configureNodeCoverage(input);
    case "missing-dotnet-test-project":
      return configureDotNetTestProject(input);
    case "missing-dotnet-coverage-collector":
      return configureDotNetCoverageCollector(input);
    case "missing-dart-test-dependency":
      return configureDartTestDependency(input);
    case "missing-dart-analysis-options":
      return configureDartAnalysisOptions(input);
    case "missing-ci-test-step":
      return configureCiWorkflow(input);
  }
}
