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
]);

const PLACEHOLDER_TEST_SCRIPT_PATTERNS: readonly RegExp[] = [
  /^echo\s+["']?error:\s*no test specified["']?\s*&&\s*exit\s+1$/i,
  /^echo\b[^&|;]*&&\s*exit\s+1$/i,
  /^exit\s+0$/i,
  /^true$/i,
];

const DOTNET_TEST_CSPROJ_NAME_RE = /(?:\.|^)(?:tests?|specs?|xunit|nunit|mstest)\.csproj$/i;
const DOTNET_IS_TEST_PROJECT_RE = /<IsTestProject>\s*true\s*<\/IsTestProject>/i;
const DOTNET_TEST_PACKAGE_RE =
  /<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'](?:xunit|xunit\.v3|nunit|MSTest\.TestFramework|MSTest|Microsoft\.NET\.Test\.Sdk|TUnit)["']/i;
const DOTNET_COVERAGE_PACKAGE_RE =
  /<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'](?:coverlet\.collector|coverlet\.msbuild|Microsoft\.CodeCoverage|AltCover|FineCodeCoverage)["']/i;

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

function hasAnyKnownRunner(
  pkg: PackageJsonRecord,
  rootPkg: PackageJsonRecord | null,
): "jest" | "mocha" | "vitest" | "node-test" | null {
  if (hasPackageDep(pkg, "vitest") || hasPackageDep(rootPkg, "vitest")) {
    return "vitest";
  }
  if (hasPackageDep(pkg, "jest") || hasPackageDep(rootPkg, "jest")) {
    return "jest";
  }
  if (hasPackageDep(pkg, "mocha") || hasPackageDep(rootPkg, "mocha")) {
    return "mocha";
  }
  if (
    anyScriptMatches(pkg, /\bnode\s+(?:--[\w-]+\s+)*--test\b/i) ||
    anyScriptMatches(rootPkg, /\bnode\s+(?:--[\w-]+\s+)*--test\b/i)
  ) {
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
  const rootPkg =
    input.projectPath === "."
      ? null
      : readOptionalPackageJson(path.join(path.resolve(input.workspacePath), "package.json"));
  const pkg = readPackageJson(pkgPath);
  const scripts = ensureScripts(pkg);

  const detectedRunner = hasAnyKnownRunner(pkg, rootPkg);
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
    if (!hasPackageDep(pkg, "vitest") && !hasPackageDep(rootPkg, "vitest")) {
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
  const rootPkg =
    input.projectPath === "."
      ? null
      : readOptionalPackageJson(path.join(path.resolve(input.workspacePath), "package.json"));

  const hasTsConfig = existsSync(path.join(projectDir, "tsconfig.json"));
  const hasTsFiles =
    hasTsConfig ||
    findFilesRecursive(projectDir, (f) => /\.(?:ts|tsx|mts|cts)$/i.test(f)).length > 0;
  const ext = hasTsFiles ? "ts" : "js";

  const srcDir = path.join(projectDir, "src");
  const targetDir = existsSync(srcDir) && statSync(srcDir).isDirectory() ? srcDir : projectDir;
  mkdirSync(targetDir, { recursive: true });

  let fileName = `smoke.test.${ext}`;
  let targetPath = path.join(targetDir, fileName);
  let counter = 1;
  while (existsSync(targetPath)) {
    fileName = `smoke.${counter}.test.${ext}`;
    targetPath = path.join(targetDir, fileName);
    counter += 1;
  }

  const runner = hasAnyKnownRunner(pkg ?? {}, rootPkg);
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
  const rootPkg =
    input.projectPath === "."
      ? null
      : readOptionalPackageJson(path.join(path.resolve(input.workspacePath), "package.json"));
  const pkg = readPackageJson(pkgPath);
  const scripts = ensureScripts(pkg);

  const runner = hasAnyKnownRunner(pkg, rootPkg);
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
    if (!hasPackageDep(pkg, "vitest") && !hasPackageDep(rootPkg, "vitest")) {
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

function isDotNetTestProject(csprojPath: string, xml: string): boolean {
  const fileName = path.basename(csprojPath);
  return (
    DOTNET_TEST_CSPROJ_NAME_RE.test(fileName) ||
    DOTNET_IS_TEST_PROJECT_RE.test(xml) ||
    DOTNET_TEST_PACKAGE_RE.test(xml)
  );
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
    return !isDotNetTestProject(csprojPath, xml);
  });

  if (!prodCsproj) {
    throw new Error(`No production .csproj found under "${input.projectPath}".`);
  }

  const prodXml = readFileSync(prodCsproj, "utf8");
  const tfm = extractTargetFramework(prodXml);
  const prodName = path.basename(prodCsproj, ".csproj");
  const testProjectName = `${prodName}.Tests`;

  const hasSrcDir =
    existsSync(path.join(groupDir, "src")) && statSync(path.join(groupDir, "src")).isDirectory();
  const testProjectDir = hasSrcDir
    ? path.join(groupDir, "tests", testProjectName)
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

function configureDotNetCoverageCollector(
  input: ConfigureTestingSetupInput,
): ConfigureTestingSetupResult {
  const groupDir = resolveContainedPath(input.workspacePath, input.projectPath);
  const allCsprojs = findFilesRecursive(groupDir, (f) => f.toLowerCase().endsWith(".csproj"));

  const testCsproj = allCsprojs.find((csprojPath) => {
    const xml = readFileSync(csprojPath, "utf8");
    return isDotNetTestProject(csprojPath, xml);
  });

  if (!testCsproj) {
    throw new Error(`No .NET test project (.csproj) found under "${input.projectPath}".`);
  }

  const xml = readFileSync(testCsproj, "utf8");
  const relCsproj = toRelPosix(input.workspacePath, testCsproj);
  if (DOTNET_COVERAGE_PACKAGE_RE.test(xml)) {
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
    if (existsSync(path.join(resolvedRoot, "package.json"))) {
      ecosystems.add("node-ts");
    }
    if (
      findFilesRecursive(resolvedRoot, (f) => f.endsWith(".sln") || f.endsWith(".csproj")).length >
      0
    ) {
      ecosystems.add("dotnet");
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
      return configureNodeTestFiles(input);
    case "missing-coverage-config":
      return configureNodeCoverage(input);
    case "missing-dotnet-test-project":
      return configureDotNetTestProject(input);
    case "missing-dotnet-coverage-collector":
      return configureDotNetCoverageCollector(input);
    case "missing-ci-test-step":
      return configureCiWorkflow(input);
  }
}
