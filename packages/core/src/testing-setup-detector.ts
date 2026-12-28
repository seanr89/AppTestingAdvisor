import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
  Ecosystem,
  TestingSetupGap,
  TestingSetupGapCategory,
  TestingSetupGapSeverity,
} from "@ata/shared";
import type { DetectedProject, DiscoveredReport, ExcludedSourceFile } from "./detector.js";
import { toPosixPath } from "./exclusions.js";
import {
  ancestorPropsMentionCoverage,
  collectTransitiveProjectReferences,
  findImmediateTestSubdirs,
  hasDotNetCoverageCollector,
  hasTestDirectorySegment,
  isDotNetTestCsproj,
  isDotNetTestSupportCsproj,
  isNodeTestOnlyProject,
  parseCsprojProjectReferences,
  parseSlnProjectReferences,
  resolveContainedRelativePosix,
} from "./project-layout.js";
import { isTestFile, linkTestFiles } from "./test-linker.js";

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

const CI_TEST_STEP_RE =
  /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?::[\w-]+)?\b|\b(?:vitest|jest|mocha)\b|\bdotnet\s+test\b|\b(?:flutter|dart)\s+(?:test|analyze)\b|\bmelos\s+run\s+(?:test|analyze)\b|\bmake\s+(?:-\w+\s+)*(?:test|check)\b|\bnode\s+(?:--[\w-]+\s+)*--test\b/i;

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
  ecosystem?: Ecosystem,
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

function hasFileDependencyTarget(
  projectPath: string,
  pkg: PackageJsonShape,
  targetProjectPath: string,
): boolean {
  const baseDir = projectPath === "." ? "" : projectPath;
  const normalizedTarget = toPosixPath(targetProjectPath).replace(/^\/+|\/+$/g, "");
  for (const section of [pkg.dependencies, pkg.devDependencies]) {
    if (typeof section !== "object" || section === null || Array.isArray(section)) {
      continue;
    }
    for (const rawValue of Object.values(section)) {
      if (typeof rawValue !== "string") {
        continue;
      }
      const trimmed = rawValue.trim();
      if (!/^file:/i.test(trimmed)) {
        continue;
      }
      const fileSpec = trimmed.slice("file:".length);
      const resolved = resolveContainedRelativePosix(baseDir, fileSpec);
      if (resolved !== null && resolved === normalizedTarget) {
        return true;
      }
    }
  }
  return false;
}

function hasCoverageConfigInProjectOrTestDirs(projectDir: string): boolean {
  if (hasCoverageConfigFile(projectDir)) {
    return true;
  }
  for (const subdir of findImmediateTestSubdirs(projectDir)) {
    if (hasCoverageConfigFile(subdir)) {
      return true;
    }
  }
  return false;
}

function hasNodeRunner(
  deps: ReadonlySet<string>,
  scripts: Readonly<Record<string, string>>,
): boolean {
  if ([...NODE_TEST_RUNNER_DEPS].some((dep) => deps.has(dep))) {
    return true;
  }
  return Object.values(scripts).some((value) => NODE_RUNNER_SCRIPT_RE.test(value));
}

interface NodeProjectInfo {
  project: DetectedProject;
  projectDir: string;
  pkg: PackageJsonShape;
  deps: Set<string>;
  scripts: Record<string, string>;
  childNodeProjects: DetectedProject[];
  isContainerWithChildren: boolean;
  ownFiles: string[];
  isTestOnly: boolean;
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

  const allProdJsTsFiles = allNodeFilesList.filter((file) => !isTestFile(file));
  const allTestJsTsFiles = allNodeFilesList.filter((file) => isTestFile(file));
  const linkedTestsMap =
    allProdJsTsFiles.length > 0 && allTestJsTsFiles.length > 0
      ? linkTestFiles(workspacePath, allProdJsTsFiles, allTestJsTsFiles)
      : new Map<string, string[]>();

  // First pass: load metadata and preliminary container/test-dir flags.
  const preliminaryInfos = nodeProjects
    .map((project) => {
      const projectDir =
        project.path === "." ? workspacePath : path.resolve(workspacePath, project.path);
      const pkg =
        project.path === "." ? rootPkg : readJsonFile(path.join(projectDir, "package.json"));
      if (!pkg) {
        return null;
      }
      const childNodeProjects = nodeProjects.filter(
        (other) => other.path !== project.path && isUnderDir(other.path, project.path),
      );
      const isContainerWithChildren =
        childNodeProjects.length > 0 && isWorkspaceContainer(projectDir, pkg);
      const ownFiles = allNodeFilesList.filter((file) => {
        if (!isUnderDir(file, project.path)) {
          return false;
        }
        return !childNodeProjects.some((child) => isUnderDir(file, child.path));
      });
      return {
        project,
        projectDir,
        pkg,
        deps: collectDeps(pkg),
        scripts: collectScripts(pkg),
        childNodeProjects,
        isContainerWithChildren,
        ownFiles,
      };
    })
    .filter((info): info is NonNullable<typeof info> => info !== null);

  const hasOtherProductionProjects = preliminaryInfos.some(
    (info) => !info.isContainerWithChildren && !hasTestDirectorySegment(info.project.path),
  );

  const projectInfos: NodeProjectInfo[] = preliminaryInfos.map((info) => ({
    ...info,
    isTestOnly: isNodeTestOnlyProject({
      projectPath: info.project.path,
      packageName: info.project.name,
      pkg: info.pkg as Record<string, unknown>,
      ownFiles: info.ownFiles,
      testFilePredicate: isTestFile,
      isWorkspaceContainer: info.isContainerWithChildren,
      hasOtherProductionProjects,
    }),
  }));

  const prodInfos = projectInfos.filter((info) => !info.isTestOnly);
  const testOnlyInfos = projectInfos.filter((info) => info.isTestOnly);

  // Associate test-only companion projects with production projects they cover.
  const companionsByProdPath = new Map<string, NodeProjectInfo[]>();
  const associatedProdsByTestPath = new Map<string, NodeProjectInfo[]>();

  const linkCompanion = (prodInfo: NodeProjectInfo, testInfo: NodeProjectInfo): void => {
    let prodList = companionsByProdPath.get(prodInfo.project.path);
    if (!prodList) {
      prodList = [];
      companionsByProdPath.set(prodInfo.project.path, prodList);
    }
    if (!prodList.includes(testInfo)) {
      prodList.push(testInfo);
    }

    let testList = associatedProdsByTestPath.get(testInfo.project.path);
    if (!testList) {
      testList = [];
      associatedProdsByTestPath.set(testInfo.project.path, testList);
    }
    if (!testList.includes(prodInfo)) {
      testList.push(prodInfo);
    }
  };

  for (const testInfo of testOnlyInfos) {
    // 1. Direct nesting under the deepest non-container production project.
    const enclosingProd = prodInfos
      .filter(
        (prod) =>
          !prod.isContainerWithChildren &&
          prod.project.path !== testInfo.project.path &&
          isUnderDir(testInfo.project.path, prod.project.path),
      )
      .sort((a, b) => b.project.path.length - a.project.path.length)[0];
    if (enclosingProd) {
      linkCompanion(enclosingProd, testInfo);
    }

    // 2. Package dependency or file: dependency pointing at a production project.
    for (const prod of prodInfos) {
      if (prod.isContainerWithChildren) {
        continue;
      }
      const lowerProdName = prod.project.name.toLowerCase();
      if (
        (lowerProdName.length > 0 && testInfo.deps.has(lowerProdName)) ||
        hasFileDependencyTarget(testInfo.project.path, testInfo.pkg, prod.project.path)
      ) {
        linkCompanion(prod, testInfo);
      }
    }

    // 3. Test files inside the companion project statically linked to production source files.
    for (const prod of prodInfos) {
      if (prod.isContainerWithChildren) {
        continue;
      }
      const prodSourceFiles = prod.ownFiles.filter((file) => !isTestFile(file));
      const hasLink = prodSourceFiles.some((sourceFile) => {
        const linked = linkedTestsMap.get(sourceFile);
        return linked?.some((testFile) => isUnderDir(testFile, testInfo.project.path)) ?? false;
      });
      if (hasLink) {
        linkCompanion(prod, testInfo);
      }
    }
  }

  const gaps: TestingSetupGap[] = [];
  const emittedGapIds = new Set<string>();
  const pushGap = (gap: TestingSetupGap): void => {
    if (!emittedGapIds.has(gap.id)) {
      emittedGapIds.add(gap.id);
      gaps.push(gap);
    }
  };

  for (const info of prodInfos) {
    const { project, projectDir, deps: projectDeps, scripts: projectScripts } = info;
    const companions = companionsByProdPath.get(project.path) ?? [];

    const combinedDeps = new Set<string>([...rootDeps, ...projectDeps]);
    const combinedScripts: Record<string, string> = {};
    if (project.path !== ".") {
      Object.assign(combinedScripts, rootScripts);
    }
    Object.assign(combinedScripts, projectScripts);
    for (const companion of companions) {
      for (const dep of companion.deps) {
        combinedDeps.add(dep);
      }
      for (const [key, value] of Object.entries(companion.scripts)) {
        if (combinedScripts[key] === undefined || combinedScripts[key].length === 0) {
          combinedScripts[key] = value;
        }
      }
    }
    const combinedScriptValues = [
      ...Object.values(projectScripts),
      ...(project.path === "." ? [] : Object.values(rootScripts)),
      ...companions.flatMap((companion) => Object.values(companion.scripts)),
    ];

    // 1. Missing or placeholder test script.
    const testScript = projectScripts.test;
    const hasAltTestScript = Object.entries(projectScripts).some(
      ([key, value]) => key.startsWith("test:") && value.length > 0,
    );
    const companionHasRealTestScript = companions.some((companion) => {
      const cTest = companion.scripts.test;
      if (cTest && cTest.length > 0 && !isPlaceholderTestScript(cTest)) {
        return true;
      }
      return Object.entries(companion.scripts).some(
        ([key, value]) => key.startsWith("test:") && value.length > 0,
      );
    });

    if (testScript && isPlaceholderTestScript(testScript) && !companionHasRealTestScript) {
      pushGap(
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
    } else if (
      (!testScript || testScript.length === 0) &&
      !hasAltTestScript &&
      !companionHasRealTestScript
    ) {
      pushGap(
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
      pushGap(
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
    if (!info.isContainerWithChildren) {
      const ownTestFiles = info.ownFiles.filter((file) => isTestFile(file));
      const nonTestFiles = info.ownFiles.filter((file) => !isTestFile(file));
      const companionTestFileCount = companions.reduce(
        (sum, companion) => sum + companion.ownFiles.filter((file) => isTestFile(file)).length,
        0,
      );
      const hasExternalLinkedTest = nonTestFiles.some(
        (sourceFile) => (linkedTestsMap.get(sourceFile)?.length ?? 0) > 0,
      );
      const isLeafProject = info.childNodeProjects.length === 0;

      if (
        (nonTestFiles.length > 0 || isLeafProject) &&
        ownTestFiles.length === 0 &&
        companionTestFileCount === 0 &&
        !hasExternalLinkedTest
      ) {
        pushGap(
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
      companions.some(
        (companion) =>
          (companion.scripts.coverage !== undefined && companion.scripts.coverage.length > 0) ||
          (companion.scripts["test:coverage"] !== undefined &&
            companion.scripts["test:coverage"].length > 0),
      ) ||
      combinedScriptValues.some((value) => NODE_COVERAGE_SCRIPT_RE.test(value));
    const hasCoverageDep = [...NODE_COVERAGE_DEPS].some((dep) => combinedDeps.has(dep));
    const hasConfigCoverage =
      hasCoverageConfigInProjectOrTestDirs(projectDir) ||
      companions.some((companion) => hasCoverageConfigInProjectOrTestDirs(companion.projectDir)) ||
      (project.path !== "." && rootHasCoverageConfigFile);

    if (!hasCoverageScript && !hasCoverageDep && !hasConfigCoverage && !hasNodeCoverageReport) {
      const prodOwnsRunner = hasNodeRunner(projectDeps, projectScripts);
      const runnerCompanions = companions.filter((companion) =>
        hasNodeRunner(companion.deps, companion.scripts),
      );
      const targetInfo =
        !prodOwnsRunner && runnerCompanions.length === 1 && runnerCompanions[0] !== undefined
          ? runnerCompanions[0]
          : info;

      pushGap(
        makeGap(
          targetInfo.project.path,
          targetInfo.project.name,
          "missing-coverage-config",
          "medium",
          "Missing coverage configuration",
          `Project "${targetInfo.project.name}" does not configure a code coverage tool or coverage script.`,
          'Install "@vitest/coverage-v8" (or "c8"/"nyc") and add a "test:coverage" script (e.g. "vitest run --coverage").',
          "node-ts",
        ),
      );
    }
  }

  // Test-only companion projects: never flag `missing-test-files`, avoid duplicating gaps owned
  // by an enclosing or associated production project, and still surface explicit placeholders.
  for (const testInfo of testOnlyInfos) {
    const { project, deps: projectDeps, scripts: projectScripts } = testInfo;
    const testScript = projectScripts.test;
    if (testScript && isPlaceholderTestScript(testScript)) {
      pushGap(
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
    }

    const associatedProds = associatedProdsByTestPath.get(project.path) ?? [];
    const hasEnclosingProject = projectInfos.some(
      (other) =>
        other.project.path !== project.path && isUnderDir(project.path, other.project.path),
    );
    if (associatedProds.length > 0 || hasEnclosingProject) {
      continue;
    }

    const combinedDeps = new Set<string>([...rootDeps, ...projectDeps]);
    const combinedScriptValues = [...Object.values(projectScripts), ...Object.values(rootScripts)];
    const hasAltTestScript = Object.entries(projectScripts).some(
      ([key, value]) => key.startsWith("test:") && value.length > 0,
    );

    if ((!testScript || testScript.length === 0) && !hasAltTestScript) {
      pushGap(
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

    if (!hasNodeRunner(combinedDeps, { ...rootScripts, ...projectScripts })) {
      pushGap(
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

    const hasCoverageScript =
      (projectScripts.coverage !== undefined && projectScripts.coverage.length > 0) ||
      (projectScripts["test:coverage"] !== undefined &&
        projectScripts["test:coverage"].length > 0) ||
      (rootScripts.coverage !== undefined && rootScripts.coverage.length > 0) ||
      (rootScripts["test:coverage"] !== undefined && rootScripts["test:coverage"].length > 0) ||
      combinedScriptValues.some((value) => NODE_COVERAGE_SCRIPT_RE.test(value));
    const hasCoverageDep = [...NODE_COVERAGE_DEPS].some((dep) => combinedDeps.has(dep));
    const hasConfigCoverage =
      hasCoverageConfigInProjectOrTestDirs(testInfo.projectDir) || rootHasCoverageConfigFile;

    if (!hasCoverageScript && !hasCoverageDep && !hasConfigCoverage && !hasNodeCoverageReport) {
      pushGap(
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
  isTestSupportProject: boolean;
  hasCoverageCollector: boolean;
  projectReferences: string[];
}

function deriveDotNetSubprojectRoot(dirPath: string): string {
  const normalized = toPosixPath(dirPath).replace(/^\/+|\/+$/g, "");
  if (normalized.length === 0 || normalized === ".") {
    return ".";
  }
  const segments = normalized.split("/");
  const srcIndex = segments.indexOf("src");
  if (srcIndex > 0) {
    return segments.slice(0, srcIndex).join("/");
  }
  return ".";
}

function detectDotNetGaps(input: DetectTestingSetupGapsInput): TestingSetupGap[] {
  const { workspacePath, projects, reports = [] } = input;
  const dotnetProjects = projects.filter((project) => project.ecosystem === "dotnet");
  if (dotnetProjects.length === 0) {
    return [];
  }

  const hasDotNetCoverageReport = reports.some((report) => report.ecosystem === "dotnet");
  const propsCache = new Map<string, boolean>();

  const slnProjects = dotnetProjects
    .filter((project) => project.manifests.some((manifest) => manifest.endsWith(".sln")))
    .sort((a, b) => b.path.length - a.path.length);
  const slnDirs = slnProjects.map((project) => project.path);

  const slnMemberCsprojs = new Map<string, Set<string>>();
  for (const slnProject of slnProjects) {
    const projectDir =
      slnProject.path === "." ? workspacePath : path.resolve(workspacePath, slnProject.path);
    const members = slnMemberCsprojs.get(slnProject.path) ?? new Set<string>();
    for (const manifest of slnProject.manifests) {
      if (!manifest.endsWith(".sln")) {
        continue;
      }
      const relSln =
        slnProject.path === "."
          ? manifest
          : toPosixPath(path.posix.join(slnProject.path, manifest));
      const content = readTextFile(path.join(projectDir, manifest)) ?? "";
      for (const member of parseSlnProjectReferences(relSln, content)) {
        members.add(member.toLowerCase());
      }
    }
    slnMemberCsprojs.set(slnProject.path, members);
  }

  const inspectedCsprojs: InspectedCsproj[] = [];
  const refGraph = new Map<string, string[]>();

  for (const project of dotnetProjects) {
    const projectDir =
      project.path === "." ? workspacePath : path.resolve(workspacePath, project.path);
    for (const manifest of project.manifests) {
      if (!manifest.endsWith(".csproj")) {
        continue;
      }
      const projectPath =
        project.path === "." ? manifest : toPosixPath(path.posix.join(project.path, manifest));
      const csprojAbsPath = path.join(projectDir, manifest);
      const xml = readTextFile(csprojAbsPath) ?? "";
      const isTestProject = isDotNetTestCsproj(manifest, xml);
      const isTestSupportProject = isDotNetTestSupportCsproj(projectPath, xml);
      const hasCoverageCollector =
        hasDotNetCoverageCollector(xml) ||
        ancestorPropsMentionCoverage(workspacePath, projectDir, propsCache);
      const projectReferences = parseCsprojProjectReferences(projectPath, xml);

      refGraph.set(projectPath, projectReferences);
      inspectedCsprojs.push({
        projectPath,
        name: path.basename(manifest, ".csproj"),
        dirPath: project.path,
        isTestProject,
        isTestSupportProject,
        hasCoverageCollector,
        projectReferences,
      });
    }
  }

  if (inspectedCsprojs.length === 0) {
    return [];
  }

  const allProductionCsprojs = inspectedCsprojs.filter(
    (c) => !c.isTestProject && !c.isTestSupportProject,
  );
  if (allProductionCsprojs.length === 0) {
    return [];
  }

  const allTestCsprojs = inspectedCsprojs.filter((c) => c.isTestProject);
  const transitiveRefsByTest = new Map<string, Set<string>>();
  for (const testCsproj of allTestCsprojs) {
    const refs = collectTransitiveProjectReferences(testCsproj.projectPath, refGraph);
    transitiveRefsByTest.set(
      testCsproj.projectPath,
      new Set([...refs].map((ref) => ref.toLowerCase())),
    );
  }

  const resolveGroupPath = (csproj: InspectedCsproj): string => {
    const lowerPath = csproj.projectPath.toLowerCase();
    for (const slnProject of slnProjects) {
      const members = slnMemberCsprojs.get(slnProject.path);
      if (members?.has(lowerPath)) {
        return slnProject.path;
      }
    }
    const enclosingSlnDir = slnDirs.find((slnDir) => isUnderDir(csproj.dirPath, slnDir));
    if (enclosingSlnDir !== undefined) {
      return enclosingSlnDir;
    }
    return deriveDotNetSubprojectRoot(csproj.dirPath);
  };

  const groups = new Map<string, { name: string; productionProjects: InspectedCsproj[] }>();
  for (const csproj of allProductionCsprojs) {
    const groupPath = resolveGroupPath(csproj);
    let group = groups.get(groupPath);
    if (!group) {
      const slnProject = slnProjects.find((p) => p.path === groupPath);
      const groupName =
        slnProject?.name ??
        path.basename(groupPath === "." ? workspacePath : path.resolve(workspacePath, groupPath));
      group = { name: groupName, productionProjects: [] };
      groups.set(groupPath, group);
    }
    group.productionProjects.push(csproj);
  }

  const gaps: TestingSetupGap[] = [];
  for (const [groupPath, group] of groups) {
    const prodPathLowerSet = new Set(
      group.productionProjects.map((prod) => prod.projectPath.toLowerCase()),
    );
    const groupSlnMembers = slnMemberCsprojs.get(groupPath);

    const associatedTests = allTestCsprojs.filter((testCsproj) => {
      const testLower = testCsproj.projectPath.toLowerCase();

      // 1. Direct or transitive `<ProjectReference>` link to any production project in the group.
      const refs = transitiveRefsByTest.get(testCsproj.projectPath);
      if (refs) {
        for (const prodLower of prodPathLowerSet) {
          if (refs.has(prodLower)) {
            return true;
          }
        }
      }

      // 2. Explicit `.sln` membership.
      if (groupSlnMembers?.has(testLower)) {
        return true;
      }

      // 3. Same directory/solution group fallback (unless explicitly claimed by a deeper `.sln` group).
      if (isUnderDir(testCsproj.dirPath, groupPath)) {
        const deeperOwner = slnProjects.find(
          (slnProject) =>
            slnProject.path !== groupPath &&
            slnProject.path.length > groupPath.length &&
            isUnderDir(slnProject.path, groupPath) &&
            (slnMemberCsprojs.get(slnProject.path)?.has(testLower) ?? false),
        );
        if (!deeperOwner) {
          return true;
        }
      }

      return false;
    });

    if (associatedTests.length === 0) {
      gaps.push(
        makeGap(
          groupPath,
          group.name,
          "missing-dotnet-test-project",
          "high",
          "Missing .NET test project",
          `.NET workspace "${group.name}" has ${group.productionProjects.length} application ${group.productionProjects.length === 1 ? "project" : "projects"} but no companion test project.`,
          "Create a test project (e.g. `dotnet new xunit -n MyApp.Tests`), add a ProjectReference, and install `coverlet.collector`.",
          "dotnet",
        ),
      );
      continue;
    }

    const hasCollector = associatedTests.some((c) => c.hasCoverageCollector);
    if (!hasCollector && !hasDotNetCoverageReport) {
      gaps.push(
        makeGap(
          groupPath,
          group.name,
          "missing-dotnet-coverage-collector",
          "medium",
          "Missing .NET coverage collector",
          `.NET workspace "${group.name}" has test ${associatedTests.length === 1 ? "project" : "projects"} but no coverage collector package configured.`,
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
function detectDartGaps(input: DetectTestingSetupGapsInput): TestingSetupGap[] {
  const { workspacePath, projects, sourceFiles, excludedFiles = [] } = input;
  const dartProjects = projects.filter((project) => project.ecosystem === "flutter-dart");
  if (dartProjects.length === 0) {
    return [];
  }

  const allDartFiles = new Set<string>();
  for (const file of sourceFiles) {
    if (file.endsWith(".dart")) {
      allDartFiles.add(toPosixPath(file));
    }
  }
  for (const excluded of excludedFiles) {
    if (excluded.ecosystem === "flutter-dart" || excluded.path.endsWith(".dart")) {
      allDartFiles.add(toPosixPath(excluded.path));
    }
  }
  const allDartFilesList = [...allDartFiles];
  const rootHasAnalysisOptions = existsSync(path.join(workspacePath, "analysis_options.yaml"));

  const gaps: TestingSetupGap[] = [];
  for (const project of dartProjects) {
    const projectDir =
      project.path === "." ? workspacePath : path.resolve(workspacePath, project.path);
    const childDartProjects = dartProjects.filter(
      (other) => other.path !== project.path && isUnderDir(other.path, project.path),
    );
    const ownFiles = allDartFilesList.filter((file) => {
      if (!isUnderDir(file, project.path)) {
        return false;
      }
      return !childDartProjects.some((child) => isUnderDir(file, child.path));
    });

    // Skip Melos / multi-package workspace roots with no own lib/ Dart files.
    const hasOwnLibFiles = ownFiles.some((file) => {
      const rel = project.path === "." ? file : file.slice(project.path.length + 1);
      return rel.startsWith("lib/");
    });
    if (childDartProjects.length > 0 && !hasOwnLibFiles) {
      continue;
    }

    const pubspecContent = readTextFile(path.join(projectDir, "pubspec.yaml")) ?? "";
    const isFlutter = Boolean(project.isFlutter);
    const requiredTestDep = isFlutter ? "flutter_test" : "test";
    const devDepsMatch = /^dev_dependencies\s*:\s*\r?\n((?:[ \t]+.*|\r?\n)*)/m.exec(pubspecContent);
    const devDepsBlock = devDepsMatch?.[1] ?? "";
    const hasTestDep = new RegExp(`^[ \\t]+${requiredTestDep}\\s*:`, "m").test(devDepsBlock);

    if (!hasTestDep) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "missing-dart-test-dependency",
          "high",
          `Missing ${requiredTestDep} devDependency`,
          `${isFlutter ? "Flutter" : "Dart"} project "${project.name}" does not list "${requiredTestDep}" under dev_dependencies in pubspec.yaml.`,
          isFlutter
            ? "Add `flutter_test: { sdk: flutter }` under `dev_dependencies` in pubspec.yaml."
            : "Add `test: ^1.25.0` under `dev_dependencies` in pubspec.yaml.",
          "flutter-dart",
        ),
      );
    }

    const ownTestFiles = ownFiles.filter((file) => isTestFile(file));
    const nonTestFiles = ownFiles.filter((file) => !isTestFile(file));
    const isLeafProject = childDartProjects.length === 0;
    if ((nonTestFiles.length > 0 || isLeafProject) && ownTestFiles.length === 0) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "missing-test-files",
          "high",
          "No Dart test files found",
          `Project "${project.name}" does not contain any discovered *_test.dart files under test/.`,
          "Add unit tests under `test/` (e.g. `test/service_test.dart`) mirroring `lib/`.",
          "flutter-dart",
        ),
      );
    }

    const hasAnalysisOptions =
      existsSync(path.join(projectDir, "analysis_options.yaml")) ||
      (project.path !== "." && rootHasAnalysisOptions);
    if (!hasAnalysisOptions) {
      gaps.push(
        makeGap(
          project.path,
          project.name,
          "missing-dart-analysis-options",
          "medium",
          "Missing analysis_options.yaml",
          `Project "${project.name}" has no analysis_options.yaml linter configuration for ${isFlutter ? "`flutter analyze`" : "`dart analyze`"}.`,
          isFlutter
            ? "Create `analysis_options.yaml` with `include: package:flutter_lints/flutter.yaml`."
            : "Create `analysis_options.yaml` with `include: package:lints/recommended.yaml`.",
          "flutter-dart",
        ),
      );
    }
  }

  return gaps;
}

export function detectTestingSetupGaps(input: DetectTestingSetupGapsInput): TestingSetupGap[] {
  const gaps: TestingSetupGap[] = [
    ...detectNodeTsGaps(input),
    ...detectDotNetGaps(input),
    ...detectDartGaps(input),
  ];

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
