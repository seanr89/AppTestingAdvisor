import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { toPosixPath } from "./exclusions.js";

export const NODE_TEST_DIR_NAMES = [
  "tests",
  "test",
  "spec",
  "specs",
  "__tests__",
  "e2e",
  "e2e-tests",
  "unit-tests",
  "integration-tests",
] as const;

const NODE_TEST_DIR_NAME_SET = new Set<string>(NODE_TEST_DIR_NAMES);

const TEST_DIR_SUFFIX_RE = /(?:-|\.)(?:tests?|specs?|e2e)$/i;
const NODE_TEST_PACKAGE_NAME_RE = /(?:^|\/|-|\.)(?:tests?|specs?|e2e)$/i;

const NESTED_TEST_DIR_CANDIDATES = [
  "tests/unit",
  "tests",
  "test",
  "spec",
  "specs",
  "__tests__",
  "src/__tests__",
  "e2e",
] as const;

const IMMEDIATE_TEST_SUBDIR_NAMES = ["tests", "test", "spec", "specs", "__tests__", "e2e"] as const;

// Delimited test project names match case-insensitively (`Api.UnitTests.csproj`, `api-tests.csproj`).
const DOTNET_TEST_CSPROJ_DELIMITED_RE =
  /(?:^|[._-])(?:(?:unit|integration|functional|component|contract|acceptance|endtoend|e2e|system|smoke)[._-]?)?(?:tests?|specs?|xunit|nunit|mstest)\.csproj$/i;

// Non-delimited PascalCase suffixes remain case-sensitive so `Contests.csproj` is not misclassified.
const DOTNET_TEST_CSPROJ_PASCAL_RE = /(?:Tests|Specs)\.csproj$/;

const DOTNET_TEST_SUPPORT_CSPROJ_NAME_RE =
  /(?:^|[._-])(?:testhelpers?|testutils?|testfixtures?|testcommon|testshared|testing)\.csproj$/i;

const DOTNET_IS_TEST_PROJECT_RE = /<IsTestProject>\s*true\s*<\/IsTestProject>/i;

const DOTNET_TEST_PACKAGE_RE =
  /<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'](?:xunit|xunit\.v3|nunit|MSTest\.TestFramework|MSTest|Microsoft\.NET\.Test\.Sdk|TUnit)["']/i;

const DOTNET_COVERAGE_PACKAGE_RE =
  /<(?:PackageReference|PackageVersion)\b[^>]*\bInclude\s*=\s*["'](?:coverlet\.collector|coverlet\.msbuild|Microsoft\.CodeCoverage|AltCover|FineCodeCoverage)["']/i;

const CSPROJ_PROJECT_REF_RE = /<ProjectReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["']/gi;

const SLN_PROJECT_REF_RE = /^Project\("[^"]+"\)\s*=\s*"[^"]+"\s*,\s*"([^"]+\.csproj)"/gim;

function safeReadTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function isDirectory(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Returns true if a single POSIX path segment represents a dedicated test directory
 * (e.g., `tests`, `spec`, `__tests__`, `e2e`, `api-tests`, `web.tests`).
 */
export function isTestDirectorySegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  return NODE_TEST_DIR_NAME_SET.has(lower) || TEST_DIR_SUFFIX_RE.test(trimmed);
}

/**
 * Returns true if any segment of a workspace-relative POSIX directory path is a test directory.
 */
export function hasTestDirectorySegment(relDirPath: string): boolean {
  const normalized = toPosixPath(relDirPath).replace(/^\/+|\/+$/g, "");
  if (normalized.length === 0 || normalized === ".") {
    return false;
  }
  return normalized.split("/").some((segment) => isTestDirectorySegment(segment));
}

/**
 * Returns true if a Node/TS package name indicates a dedicated test package.
 */
export function isNodeTestPackageName(pkgName: string): boolean {
  const trimmed = pkgName.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return NODE_TEST_PACKAGE_NAME_RE.test(trimmed);
}

function hasProductionPackageEntrypoint(pkg: Record<string, unknown> | null | undefined): boolean {
  if (!pkg) {
    return false;
  }
  for (const field of ["main", "exports", "bin"] as const) {
    const value = pkg[field];
    if (typeof value === "string" && value.trim().length > 0) {
      return true;
    }
    if (typeof value === "object" && value !== null && Object.keys(value).length > 0) {
      return true;
    }
  }
  return false;
}

export interface NodeTestOnlyProjectInput {
  projectPath: string;
  packageName?: string;
  pkg?: Record<string, unknown> | null;
  ownFiles?: readonly string[];
  testFilePredicate?: (filePath: string) => boolean;
  isWorkspaceContainer?: boolean;
  hasOtherProductionProjects?: boolean;
}

/**
 * Classifies whether a nested Node/TS project is a test-only companion project.
 */
export function isNodeTestOnlyProject(input: NodeTestOnlyProjectInput): boolean {
  const normalizedPath = toPosixPath(input.projectPath).replace(/^\/+|\/+$/g, "");
  if (normalizedPath.length === 0 || normalizedPath === "." || input.isWorkspaceContainer) {
    return false;
  }

  if (hasTestDirectorySegment(normalizedPath)) {
    return true;
  }

  if (hasProductionPackageEntrypoint(input.pkg)) {
    return false;
  }

  const ownFiles = input.ownFiles ?? [];
  const predicate = input.testFilePredicate;
  if (ownFiles.length > 0 && predicate && ownFiles.every((file) => predicate(file))) {
    const pkgName =
      input.packageName ??
      (typeof input.pkg?.name === "string" ? input.pkg.name : path.posix.basename(normalizedPath));
    if (
      input.hasOtherProductionProjects ||
      isNodeTestPackageName(pkgName) ||
      input.pkg?.private === true
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Returns existing nested test directories under `projectDir` in preference order.
 */
export function findNestedTestDirs(projectDir: string): string[] {
  const found: string[] = [];
  for (const rel of NESTED_TEST_DIR_CANDIDATES) {
    const full = path.join(projectDir, rel);
    if (isDirectory(full)) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Returns existing immediate test subdirectories under `projectDir`.
 */
export function findImmediateTestSubdirs(projectDir: string): string[] {
  const found: string[] = [];
  for (const name of IMMEDIATE_TEST_SUBDIR_NAMES) {
    const full = path.join(projectDir, name);
    if (isDirectory(full)) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Returns true if a `.csproj` filename or XML content identifies an executable .NET test project.
 */
export function isDotNetTestCsproj(fileName: string, xml?: string): boolean {
  const baseName = path.posix.basename(toPosixPath(fileName));
  if (
    DOTNET_TEST_CSPROJ_DELIMITED_RE.test(baseName) ||
    DOTNET_TEST_CSPROJ_PASCAL_RE.test(baseName)
  ) {
    return true;
  }
  if (xml !== undefined) {
    return DOTNET_IS_TEST_PROJECT_RE.test(xml) || DOTNET_TEST_PACKAGE_RE.test(xml);
  }
  return false;
}

/**
 * Returns true if a `.csproj` is a non-executable test helper/fixture/utility support project.
 */
export function isDotNetTestSupportCsproj(relCsprojPath: string, xml?: string): boolean {
  const normalized = toPosixPath(relCsprojPath);
  const baseName = path.posix.basename(normalized);
  if (isDotNetTestCsproj(baseName, xml)) {
    return false;
  }
  if (DOTNET_TEST_SUPPORT_CSPROJ_NAME_RE.test(baseName)) {
    return true;
  }
  const dir = path.posix.dirname(normalized);
  return dir !== "." && hasTestDirectorySegment(dir);
}

/**
 * Returns true if a `.csproj` or MSBuild `.props` XML mentions a .NET coverage collector package.
 */
export function hasDotNetCoverageCollector(xml: string): boolean {
  return DOTNET_COVERAGE_PACKAGE_RE.test(xml);
}

/**
 * Walks ancestor directories up to `workspacePath` looking for central package or build props
 * files mentioning a .NET coverage collector package.
 */
export function ancestorPropsMentionCoverage(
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
      const content = safeReadTextFile(path.join(current, fileName));
      if (content !== null && hasDotNetCoverageCollector(content)) {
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

/**
 * Resolves a relative include path from a `.csproj` or `.sln` directory into a normalized
 * workspace-relative POSIX path, rejecting absolute paths, unresolved MSBuild properties,
 * and workspace escapes (`..`).
 */
export function resolveContainedRelativePosix(
  baseRelDir: string,
  rawInclude: string,
): string | null {
  let cleaned = rawInclude.trim().replace(/\\/g, "/");
  if (cleaned.length === 0) {
    return null;
  }

  cleaned = cleaned.replace(/^\$\(MSBuildThisFileDirectory\)/i, "./");

  if (cleaned.includes("$(")) {
    return null;
  }
  if (cleaned.startsWith("/") || /^[a-zA-Z]:\//.test(cleaned)) {
    return null;
  }

  const normalizedBase = toPosixPath(baseRelDir).replace(/^\/+|\/+$/g, "");
  const joined =
    normalizedBase.length === 0 || normalizedBase === "."
      ? cleaned
      : path.posix.join(normalizedBase, cleaned);
  const normalized = path.posix.normalize(joined).replace(/^(?:\.\/)+/, "");

  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return null;
  }

  return normalized;
}

/**
 * Parses `<ProjectReference Include="..." />` entries from a `.csproj` XML string into
 * deduplicated, workspace-contained relative POSIX paths.
 */
export function parseCsprojProjectReferences(csprojRelPath: string, xml: string): string[] {
  const baseDir = path.posix.dirname(toPosixPath(csprojRelPath));
  const refs = new Set<string>();
  CSPROJ_PROJECT_REF_RE.lastIndex = 0;
  for (const match of xml.matchAll(CSPROJ_PROJECT_REF_RE)) {
    const rawInclude = match[1];
    if (!rawInclude) {
      continue;
    }
    const resolved = resolveContainedRelativePosix(baseDir, rawInclude);
    if (resolved !== null) {
      refs.add(resolved);
    }
  }
  return [...refs];
}

/**
 * Parses `Project("...") = "...", "path\to\Proj.csproj"` entries from a `.sln` file into
 * deduplicated, workspace-contained relative POSIX paths.
 */
export function parseSlnProjectReferences(slnRelPath: string, content: string): string[] {
  const baseDir = path.posix.dirname(toPosixPath(slnRelPath));
  const refs = new Set<string>();
  SLN_PROJECT_REF_RE.lastIndex = 0;
  for (const match of content.matchAll(SLN_PROJECT_REF_RE)) {
    const rawInclude = match[1];
    if (!rawInclude) {
      continue;
    }
    const resolved = resolveContainedRelativePosix(baseDir, rawInclude);
    if (resolved !== null) {
      refs.add(resolved);
    }
  }
  return [...refs];
}

/**
 * Performs a cycle-safe BFS over a `.csproj` `<ProjectReference>` graph (matched
 * case-insensitively) and returns all direct and transitive referenced `.csproj` paths,
 * excluding `startCsproj` itself.
 */
export function collectTransitiveProjectReferences(
  startCsproj: string,
  refGraph: ReadonlyMap<string, readonly string[]>,
): Set<string> {
  const canonicalByLower = new Map<string, string>();
  const adjacencyByLower = new Map<string, readonly string[]>();

  for (const [key, targets] of refGraph) {
    const normalizedKey = toPosixPath(key);
    const lowerKey = normalizedKey.toLowerCase();
    canonicalByLower.set(lowerKey, normalizedKey);
    adjacencyByLower.set(
      lowerKey,
      targets.map((target) => {
        const normalizedTarget = toPosixPath(target);
        const lowerTarget = normalizedTarget.toLowerCase();
        if (!canonicalByLower.has(lowerTarget)) {
          canonicalByLower.set(lowerTarget, normalizedTarget);
        }
        return normalizedTarget;
      }),
    );
  }

  const startNormalized = toPosixPath(startCsproj);
  const startLower = startNormalized.toLowerCase();
  const visited = new Set<string>([startLower]);
  const results = new Set<string>();
  const queue: string[] = [startLower];

  while (queue.length > 0) {
    const currentLower = queue.shift();
    if (currentLower === undefined) {
      break;
    }
    const targets = adjacencyByLower.get(currentLower);
    if (!targets) {
      continue;
    }
    for (const target of targets) {
      const targetLower = target.toLowerCase();
      if (visited.has(targetLower)) {
        continue;
      }
      visited.add(targetLower);
      results.add(canonicalByLower.get(targetLower) ?? target);
      queue.push(targetLower);
    }
  }

  return results;
}
