import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
  TestingSetupGap,
  TestingSetupGapCategory,
  TestingSetupGapSeverity,
} from "@ata/shared";
import type { DetectedProject, DiscoveredReport, ExcludedSourceFile } from "./detector.js";
import { toPosixPath } from "./exclusions.js";
import { isTestFile } from "./test-linker.js";

const NODE_TEST_RUNNER_DEPS = new Set([
  "vitest",
  "jest",
  "@jest/core",
  "ts-jest",
  "mocha",
  "ava",
  "tap",
  "uvu",
  "jasmine",
  "@web/test-runner",
  "@playwright/test",
  "playwright",
  "cypress",
  "qunit",
]);

const NODE_COVERAGE_DEPS = new Set([
  "@vitest/coverage-v8",
  "@vitest/coverage-istanbul",
  "c8",
  "nyc",
  "istanbul",
  "babel-plugin-istanbul",
]);

const NODE_RUNNER_SCRIPT_RE =
  /(?:^|[\s"'/\\;&|])(?:vitest|jest|mocha|ava|tap|uvu|jasmine|cypress|qunit)(?:$|[\s"'/\\;&|])|\bnode\s+(?:--[\w-]+\s+)*--test\b|\bbun\s+test\b|\bdeno\s+test\b|\bplaywright\s+test\b/i;

const NODE_COVERAGE_SCRIPT_RE =
  /--coverage\b|--experimental-test-coverage\b|(?:^|[\s"'/\\;&|])(?:c8|nyc|istanbul)(?:$|[\s"'/\\;&|])/i;

const PLACEHOLDER_TEST_SCRIPT_PATTERNS: readonly RegExp[] = [
  /^echo\s+["']?error:\s*no test specified["']?\s*&&\s*exit\s+1$/i,
  /^echo\b[^&|;]*&&\s*exit\s+1$/i,
  /^exit\s+0$/i,
  /^true$/i,
];

const NODE_COVERAGE_CONFIG_RE =
  /^(?:vitest|jest)\.config\.[cm]?[jt]s$|^vitest\.workspace\.[cm]?[jt]s$|^\.(?:c8rc|nycrc)(?:\.(?:json|ya?ml|c?js))?$/i;

const JS_TS_EXT_RE = /\.(?:[cm]?[tj]sx?)$/i;

const DOTNET_TEST_CSPROJ_NAME_RE = /(?:\.|^)(?:tests?|specs?|xunit|nunit|mstest)\.csproj$/i;
const DOTNET_IS_TEST_PROJECT_RE = /<IsTestProject>\s*true\s*<\/IsTestProject>/i;
const DOTNET_TEST_PACKAGE_RE =
  /<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'](?:xunit|xunit\.v3|nunit|MSTest\.TestFramework|MSTest|Microsoft\.NET\.Test\.Sdk|TUnit)["']/i;
const DOTNET_COVERAGE_PACKAGE_RE =
  /<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'](?:coverlet\.collector|coverlet\.msbuild|Microsoft\.CodeCoverage|AltCover|FineCodeCoverage)["']/i;

const CI_TEST_STEP_RE =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w-]+)?\b|\b(?:vitest|jest|mocha)\b|\bdotnet\s+test\b|\bmake\s+(?:-\w+\s+)*(?:test|check)\b|\bnode\s+(?:--[\w-]+\s+)*--test\b/i;

const SEVERITY_ORDER: Readonly<Record<TestingSetupGapSeverity, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

interface PackageJsonShape {
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  workspaces?: unknown;
}

export interface DetectTestingSetupGapsInput {
  workspacePath: string;
  projects: readonly DetectedProject[];
  sourceFiles: readonly string[];
  excludedFiles?: readonly ExcludedSourceFile[];
  reports?: readonly DiscoveredReport[];
}

function readJsonFile(filePath: string): PackageJsonShape | null {
  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as PackageJsonShape;
    }
  } catch {
    // Missing or malformed package.json is handled gracefully.
  }
  return null;
}

function readTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function collectDeps(pkg: PackageJsonShape | null): Set<string> {
  const deps = new Set<string>();
  if (!pkg) {
    return deps;
  }
  for (const record of [pkg.dependencies, pkg.devDependencies]) {
    if (typeof record === "object" && record !== null && !Array.isArray(record)) {
      for (const name of Object.keys(record)) {
        deps.add(name.toLowerCase());
      }
    }
  }
  return deps;
}

function collectScripts(pkg: PackageJsonShape | null): Record<string, string> {
  const scripts: Record<string, string> = {};
  if (
    !pkg ||
    typeof pkg.scripts !== "object" ||
    pkg.scripts === null ||
    Array.isArray(pkg.scripts)
  ) {
    return scripts;
  }
  for (const [key, value] of Object.entries(pkg.scripts)) {
    if (typeof value === "string") {
      scripts[key] = value.trim();
    }
  }
  return scripts;
}

function isPlaceholderTestScript(script: string): boolean {
  const normalized = script.trim().replace(/\s+/g, " ");
  if (normalized.length === 0) {
    return false;
  }
  return PLACEHOLDER_TEST_SCRIPT_PATTERNS.some((pattern) => pattern.test(normalized));
}

function isUnderDir(filePath: string, dirPath: string): boolean {
  if (dirPath === ".") {
    return true;
  }
  return filePath === dirPath || filePath.startsWith(`${dirPath}/`);
}

function makeGap(
  projectPath: string,
  projectName: string,
  category: TestingSetupGapCategory,
  severity: TestingSetupGapSeverity,
  title: string,
  message: string,
  remediationHint: string,
  ecosystem?: "node-ts" | "dotnet",
): TestingSetupGap {
  return {
    id: `${category}:${projectPath}`,
    projectPath,
    projectName,
    ...(ecosystem ? { ecosystem } : {}),
    category,
    severity,
    title,
    message,
    remediationHint,
  };
}

function hasCoverageConfigFile(dir: string): boolean {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }

  for (const name of names) {
    if (!NODE_COVERAGE_CONFIG_RE.test(name)) {
      continue;
    }
    const content = readTextFile(path.join(dir, name));
    if (content !== null && /\bcoverage\b/i.test(content)) {
      return true;
    }
    if (name.startsWith(".c8rc") || name.startsWith(".nycrc")) {
      return true;
    }
  }
  return false;
}

function isWorkspaceContainer(projectDir: string, pkg: PackageJsonShape): boolean {
  if (pkg.workspaces !== undefined) {
    if (Array.isArray(pkg.workspaces) && pkg.workspaces.length > 0) {
      return true;
    }
    if (typeof pkg.workspaces === "object" && pkg.workspaces !== null) {
      return true;
    }
  }
  return existsSync(path.join(projectDir, "pnpm-workspace.yaml"));
}

function detectNodeTsGaps(input: DetectTestingSetupGapsInput): TestingSetupGap[] {
  const { workspacePath, projects, sourceFiles, excludedFiles = [], reports = [] } = input;
  const nodeProjects = projects.filter(
    (project) => project.ecosystem === "node-ts" && project.manifests.includes("package.json"),
  );
  if (nodeProjects.length === 0) {
    return [];
  }

  const rootPkg = readJsonFile(path.join(workspacePath, "package.json"));
  const rootDeps = collectDeps(rootPkg);
  const rootScripts = collectScripts(rootPkg);
  const rootHasCoverageConfigFile = hasCoverageConfigFile(workspacePath);
  const hasNodeCoverageReport = reports.some((report) => report.ecosystem === "node-ts");

  const allNodeFiles = new Set<string>();
  for (const file of sourceFiles) {
    if (JS_TS_EXT_RE.test(file)) {
      allNodeFiles.add(toPosixPath(file));
    }
  }
  for (const excluded of excludedFiles) {
    if (excluded.ecosystem === "node-ts" || JS_TS_EXT_RE.test(excluded.path)) {
      allNodeFiles.add(toPosixPath(excluded.path));
    }
  }
  const allNodeFilesList = [...allNodeFiles];

  const gaps: TestingSetupGap[] = [];

  for (const project of nodeProjects) {
    const projectDir =
      project.path === "." ? workspacePath : path.resolve(workspacePath, project.path);
    const pkg =
      project.path === "." ? rootPkg : readJsonFile(path.join(projectDir, "package.json"));
    if (!pkg) {
      continue;
    }

    const projectDeps = collectDeps(pkg);
    const combinedDeps = new Set<string>([...rootDeps, ...projectDeps]);
    const projectScripts = collectScripts(pkg);
    const combinedScriptValues = [
      ...Object.values(projectScripts),
      ...(project.path === "." ? [] : Object.values(rootScripts)),
    ];

    const childNodeProjects = nodeProjects.filter(
      (other) => other.path !== project.path && isUnderDir(other.path, project.path),
    );
    const isContainerWithChildren =
      childNodeProjects.length > 0 && isWorkspaceContainer(projectDir, pkg);

    // 1. Missing or placeholder test script.
    const testScript = projectScripts.test;
    const hasAltTestScript = Object.entries(projectScripts).some(
      ([key, value]) => key.startsWith("test:") && value.length > 0,
    );

    if (testScript && isPlaceholderTestScript(testScript)) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "placeholder-test-script",
          "high",
          "Placeholder test script",
          `Project "${project.name}" has a placeholder "test" script ("${testScript}").`,
          'Replace scripts.test in package.json with a real runner command such as "vitest run" or "node --test".',
          "node-ts",
        ),
      );
    } else if ((!testScript || testScript.length === 0) && !hasAltTestScript) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "missing-test-script",
          "high",
          "Missing test script",
          `Project "${project.name}" has no "test" script configured in package.json.`,
          'Add a "test" script in package.json (e.g. "test": "vitest run" or "node --test").',
          "node-ts",
        ),
      );
    }

    // 2. Missing test runner.
    const hasRunnerDep = [...NODE_TEST_RUNNER_DEPS].some((dep) => combinedDeps.has(dep));
    const hasRunnerScript = combinedScriptValues.some((value) => NODE_RUNNER_SCRIPT_RE.test(value));
    if (!hasRunnerDep && !hasRunnerScript) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "missing-test-runner",
          "high",
          "Missing test runner",
          `Project "${project.name}" has no recognized test runner installed or referenced in scripts.`,
          'Install a test runner such as Vitest ("pnpm add -D vitest") or Jest, or configure "node --test".',
          "node-ts",
        ),
      );
    }

    // 3. Missing test files (skip workspace containers with child node-ts projects).
    if (!isContainerWithChildren) {
      const ownFiles = allNodeFilesList.filter((file) => {
        if (!isUnderDir(file, project.path)) {
          return false;
        }
        return !childNodeProjects.some((child) => isUnderDir(file, child.path));
      });
      const testFiles = ownFiles.filter((file) => isTestFile(file));
      const nonTestFiles = ownFiles.filter((file) => !isTestFile(file));
      const isLeafProject = childNodeProjects.length === 0;

      if ((nonTestFiles.length > 0 || isLeafProject) && testFiles.length === 0) {
        gaps.push(
          makeGap(
            project.path,
            project.name,
            "missing-test-files",
            "high",
            "No test files found",
            `Project "${project.name}" does not contain any discovered *.test.* or *.spec.* files.`,
            "Add unit test files (e.g. src/*.test.ts) covering your core modules and error paths.",
            "node-ts",
          ),
        );
      }
    }

    // 4. Missing coverage configuration.
    const hasCoverageScript =
      (projectScripts.coverage !== undefined && projectScripts.coverage.length > 0) ||
      (projectScripts["test:coverage"] !== undefined &&
        projectScripts["test:coverage"].length > 0) ||
      (rootScripts.coverage !== undefined && rootScripts.coverage.length > 0) ||
      (rootScripts["test:coverage"] !== undefined && rootScripts["test:coverage"].length > 0) ||
      combinedScriptValues.some((value) => NODE_COVERAGE_SCRIPT_RE.test(value));
    const hasCoverageDep = [...NODE_COVERAGE_DEPS].some((dep) => combinedDeps.has(dep));
    const hasConfigCoverage =
      hasCoverageConfigFile(projectDir) || (project.path !== "." && rootHasCoverageConfigFile);

    if (!hasCoverageScript && !hasCoverageDep && !hasConfigCoverage && !hasNodeCoverageReport) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "missing-coverage-config",
          "medium",
          "Missing coverage configuration",
          `Project "${project.name}" does not configure a code coverage tool or coverage script.`,
          'Install "@vitest/coverage-v8" (or "c8"/"nyc") and add a "test:coverage" script (e.g. "vitest run --coverage").',
          "node-ts",
        ),
      );
    }
  }

  return gaps;
}

interface InspectedCsproj {
  projectPath: string;
  name: string;
  dirPath: string;
  isTestProject: boolean;
  hasCoverageCollector: boolean;
}

function ancestorPropsMentionCoverage(
  workspacePath: string,
  projectDir: string,
  cache: Map<string, boolean>,
): boolean {
  const resolvedRoot = path.resolve(workspacePath);
  let current = path.resolve(projectDir);

  while (true) {
    const cached = cache.get(current);
    if (cached !== undefined) {
      return cached;
    }

    let found = false;
    for (const fileName of ["Directory.Packages.props", "Directory.Build.props"]) {
      const content = readTextFile(path.join(current, fileName));
      if (content !== null && DOTNET_COVERAGE_PACKAGE_RE.test(content)) {
        found = true;
        break;
      }
    }

    if (found) {
      cache.set(current, true);
      return true;
    }

    if (current === resolvedRoot || !current.startsWith(resolvedRoot)) {
      cache.set(current, false);
      return false;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      cache.set(current, false);
      return false;
    }
    current = parent;
  }
}

function detectDotNetGaps(input: DetectTestingSetupGapsInput): TestingSetupGap[] {
  const { workspacePath, projects, reports = [] } = input;
  const dotnetProjects = projects.filter((project) => project.ecosystem === "dotnet");
  if (dotnetProjects.length === 0) {
    return [];
  }

  const hasDotNetCoverageReport = reports.some((report) => report.ecosystem === "dotnet");
  const propsCache = new Map<string, boolean>();

  const slnDirs = dotnetProjects
    .filter((project) => project.manifests.some((manifest) => manifest.endsWith(".sln")))
    .map((project) => project.path)
    .sort((a, b) => b.length - a.length);

  const inspectedCsprojs: InspectedCsproj[] = [];
  for (const project of dotnetProjects) {
    const projectDir =
      project.path === "." ? workspacePath : path.resolve(workspacePath, project.path);
    for (const manifest of project.manifests) {
      if (!manifest.endsWith(".csproj")) {
        continue;
      }
      const csprojAbsPath = path.join(projectDir, manifest);
      const xml = readTextFile(csprojAbsPath) ?? "";
      const isTestProject =
        DOTNET_TEST_CSPROJ_NAME_RE.test(manifest) ||
        DOTNET_IS_TEST_PROJECT_RE.test(xml) ||
        DOTNET_TEST_PACKAGE_RE.test(xml);
      const hasCoverageCollector =
        DOTNET_COVERAGE_PACKAGE_RE.test(xml) ||
        ancestorPropsMentionCoverage(workspacePath, projectDir, propsCache);

      inspectedCsprojs.push({
        projectPath:
          project.path === "." ? manifest : toPosixPath(path.posix.join(project.path, manifest)),
        name: path.basename(manifest, ".csproj"),
        dirPath: project.path,
        isTestProject,
        hasCoverageCollector,
      });
    }
  }

  if (inspectedCsprojs.length === 0) {
    return [];
  }

  const groups = new Map<string, { name: string; csprojs: InspectedCsproj[] }>();
  for (const csproj of inspectedCsprojs) {
    const enclosingSlnDir = slnDirs.find((slnDir) => isUnderDir(csproj.dirPath, slnDir)) ?? ".";
    let group = groups.get(enclosingSlnDir);
    if (!group) {
      const slnProject = dotnetProjects.find(
        (p) => p.path === enclosingSlnDir && p.manifests.some((m) => m.endsWith(".sln")),
      );
      const groupName =
        slnProject?.name ?? path.basename(path.resolve(workspacePath, enclosingSlnDir));
      group = { name: groupName, csprojs: [] };
      groups.set(enclosingSlnDir, group);
    }
    group.csprojs.push(csproj);
  }

  const gaps: TestingSetupGap[] = [];
  for (const [groupPath, group] of groups) {
    const productionProjects = group.csprojs.filter((c) => !c.isTestProject);
    if (productionProjects.length === 0) {
      continue;
    }

    const testProjects = group.csprojs.filter((c) => c.isTestProject);
    if (testProjects.length === 0) {
      gaps.push(
        makeGap(
          groupPath,
          group.name,
          "missing-dotnet-test-project",
          "high",
          "Missing .NET test project",
          `.NET workspace "${group.name}" has ${productionProjects.length} application ${productionProjects.length === 1 ? "project" : "projects"} but no companion test project.`,
          "Create a test project (e.g. `dotnet new xunit -n MyApp.Tests`), add a ProjectReference, and install `coverlet.collector`.",
          "dotnet",
        ),
      );
      continue;
    }

    const hasCollector = testProjects.some((c) => c.hasCoverageCollector);
    if (!hasCollector && !hasDotNetCoverageReport) {
      gaps.push(
        makeGap(
          groupPath,
          group.name,
          "missing-dotnet-coverage-collector",
          "medium",
          "Missing .NET coverage collector",
          `.NET workspace "${group.name}" has test ${testProjects.length === 1 ? "project" : "projects"} but no coverage collector package configured.`,
          'Add `coverlet.collector` to your test project (`dotnet add package coverlet.collector`) and run `dotnet test --collect:"XPlat Code Coverage"`.',
          "dotnet",
        ),
      );
    }
  }

  return gaps;
}

function detectCiWorkflowGap(input: DetectTestingSetupGapsInput): TestingSetupGap | null {
  if (input.projects.length === 0) {
    return null;
  }

  const workflowsDir = path.join(input.workspacePath, ".github", "workflows");
  let entries: string[];
  try {
    entries = readdirSync(workflowsDir);
  } catch {
    return null;
  }

  const workflowFiles = entries.filter((name) => /\.ya?ml$/i.test(name));
  if (workflowFiles.length === 0) {
    return null;
  }

  for (const fileName of workflowFiles) {
    const content = readTextFile(path.join(workflowsDir, fileName));
    if (content !== null && CI_TEST_STEP_RE.test(content)) {
      return null;
    }
  }

  return makeGap(
    ".github/workflows",
    "GitHub Actions CI",
    "missing-ci-test-step",
    "low",
    "Missing CI test step",
    `Found ${workflowFiles.length} GitHub Actions ${workflowFiles.length === 1 ? "workflow" : "workflows"} under .github/workflows, but none run automated tests.`,
    "Add a CI step that executes your test suite (e.g. `pnpm test`, `npm test`, or `dotnet test`).",
  );
}

/**
 * Detects missing automated testing setup (test scripts, runners, test files,
 * coverage configuration, .NET test projects/collectors, and CI test steps)
 * across detected workspace projects.
 */
export function detectTestingSetupGaps(input: DetectTestingSetupGapsInput): TestingSetupGap[] {
  const gaps: TestingSetupGap[] = [...detectNodeTsGaps(input), ...detectDotNetGaps(input)];

  const ciGap = detectCiWorkflowGap(input);
  if (ciGap) {
    gaps.push(ciGap);
  }

  gaps.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    const pathDiff = a.projectPath.localeCompare(b.projectPath);
    if (pathDiff !== 0) {
      return pathDiff;
    }
    return a.category.localeCompare(b.category);
  });

  return gaps;
}
