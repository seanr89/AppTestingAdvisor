import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  collectTransitiveProjectReferences,
  hasTestDirectorySegment,
  parseCsprojProjectReferences,
} from "./project-layout.js";

const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024;

const JS_TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"] as const;
const JS_TS_TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const JS_TS_EXT_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const JS_TS_DIR_TEST_RE = /(?:^|\/)(?:__tests__|tests|test|specs?|e2e)\//i;
const CS_TEST_FILE_RE = /(?:Tests|Test|Specs|Spec)\.cs$/;
const CS_DIR_TEST_RE =
  /(?:^|\/)(?:tests|test|specs?|e2e|[^/]+\.(?:(?:Unit|Integration|Functional|Component|Contract|Acceptance|EndToEnd|E2E|System|Smoke)?Tests?|Specs?))\//i;
const DART_TEST_FILE_RE = /_test\.dart$/i;
const DART_DIR_TEST_RE = /(?:^|\/)(?:test|integration_test)\//i;

const TEST_FOLDER_PREFIX_RE = /^(?:tests|test|specs?|__tests__|e2e)\//i;
const TEST_CATEGORY_SEGMENT_RE =
  /^(?:unit|integration|functional|e2e|acceptance|component|smoke|src)$/i;
const CS_TEST_CATEGORY_SEGMENT_RE =
  /^(?:unit|integration|functional|component|acceptance|e2e|smoke)$/i;
const CS_TEST_PROJECT_SUFFIX_RE =
  /\.(?:(?:Unit|Integration|Functional|Component|Contract|Acceptance|EndToEnd|E2E|System|Smoke)?Tests?|Specs?)$/i;
const CS_TEST_PROJECT_PASCAL_SUFFIX_RE = /(?:Tests|Specs)$/;
const COMPANION_TEST_PROJECT_SUFFIXES = ["-tests", ".tests", "-e2e", "-specs", ".specs"] as const;

const JS_TS_EXTENSION_REMAPS: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"],
  ".jsx": [".tsx", ".ts", ".jsx", ".js"],
  ".mjs": [".mts", ".mjs", ".ts", ".js"],
  ".cjs": [".cts", ".cjs", ".ts", ".js"],
};

const GENERIC_FILENAMES = new Set([
  "index",
  "main",
  "app",
  "mod",
  "utils",
  "util",
  "helpers",
  "helper",
  "types",
  "constants",
  "config",
  "program",
  "startup",
]);

const GENERIC_SYMBOLS = new Set([
  "default",
  "index",
  "main",
  "handler",
  "config",
  "options",
  "result",
  "request",
  "response",
  "context",
  "state",
  "error",
  "errors",
  "model",
  "utils",
  "helper",
  "helpers",
  "program",
  "startup",
  "create",
  "update",
  "delete",
  "remove",
  "execute",
  "process",
  "validate",
  "parse",
  "format",
  "render",
  "setup",
  "build",
  "start",
  "close",
  "reset",
  "clear",
]);

type SourceLanguage = "js-ts" | "csharp" | "dart" | "other";

interface ParsedJsTsImports {
  specifiers: string[];
  nonRelativeNamedImports: Set<string>;
}

interface CSharpFileInfo {
  namespaces: Set<string>;
  declaredTypes: string[];
}

function normalizePosix(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

function detectLanguage(posixPath: string): SourceLanguage {
  if (JS_TS_EXT_RE.test(posixPath)) {
    return "js-ts";
  }
  if (/\.cs$/i.test(posixPath)) {
    return "csharp";
  }
  if (/\.dart$/i.test(posixPath)) {
    return "dart";
  }
  return "other";
}

function readTextSafe(workspaceRoot: string, posixRelPath: string): string | null {
  const fullPath = path.join(workspaceRoot, posixRelPath);
  try {
    const info = statSync(fullPath);
    if (!info.isFile() || info.size === 0 || info.size > MAX_SCAN_FILE_BYTES) {
      return null;
    }
    return readFileSync(fullPath, "utf8");
  } catch {
    return null;
  }
}

function stripCommentsAndStrings(code: string, keepStrings: boolean): string {
  let result = "";
  let i = 0;
  const len = code.length;

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    // Single-line comment `// ...`
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && code[i] !== "\n") {
        i += 1;
      }
      result += "\n";
      continue;
    }

    // Block comment `/* ... */`
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(code[i] === "*" && code[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      result += " ";
      continue;
    }

    // Verbatim C# string `@"..."`
    if (ch === "@" && next === '"') {
      if (keepStrings) {
        result += '@"';
      }
      i += 2;
      while (i < len) {
        if (code[i] === '"' && code[i + 1] === '"') {
          if (keepStrings) {
            result += '""';
          }
          i += 2;
          continue;
        }
        if (code[i] === '"') {
          if (keepStrings) {
            result += '"';
          }
          i += 1;
          break;
        }
        if (keepStrings) {
          result += code[i];
        }
        i += 1;
      }
      if (!keepStrings) {
        result += " ";
      }
      continue;
    }

    // Quoted string literal
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      if (keepStrings) {
        result += quote;
      }
      i += 1;
      while (i < len) {
        const cur = code[i];
        if (cur === "\\") {
          if (keepStrings) {
            result += cur + (code[i + 1] ?? "");
          }
          i += 2;
          continue;
        }
        if (cur === quote) {
          if (keepStrings) {
            result += quote;
          }
          i += 1;
          break;
        }
        if (keepStrings) {
          result += cur;
        }
        i += 1;
      }
      if (!keepStrings) {
        result += " ";
      }
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

function getJsTsStem(posixPath: string): string {
  const base = path.posix.basename(posixPath);
  return base.replace(JS_TS_TEST_FILE_RE, "").replace(JS_TS_EXT_RE, "");
}

function getCSharpTestBaseStem(posixPath: string): string | null {
  const base = path.posix.basename(posixPath);
  const match = /^(.+?)(?:Tests|Test|Specs|Spec)\.cs$/.exec(base);
  return match?.[1] ?? null;
}

function getSubprojectRoot(posixPath: string): string {
  const segments = posixPath.split("/");
  const markerIndex = segments.findIndex(
    (segment) =>
      segment === "src" ||
      segment === "lib" ||
      segment === "tests" ||
      segment === "test" ||
      segment === "spec" ||
      segment === "specs" ||
      segment === "__tests__" ||
      segment === "e2e",
  );
  if (markerIndex > 0) {
    return segments.slice(0, markerIndex).join("/");
  }
  if (markerIndex === 0) {
    return "";
  }
  const dir = path.posix.dirname(posixPath);
  return dir === "." ? "" : dir;
}

function stripTestSubfolderPrefix(relAfterRoot: string): string {
  let rest = relAfterRoot.replace(TEST_FOLDER_PREFIX_RE, "");
  while (true) {
    const slashIdx = rest.indexOf("/");
    if (slashIdx === -1) {
      break;
    }
    const seg = rest.slice(0, slashIdx);
    if (!TEST_CATEGORY_SEGMENT_RE.test(seg)) {
      break;
    }
    rest = rest.slice(slashIdx + 1);
  }
  return rest;
}

function isCompanionTestRoot(
  sourceProject: string,
  testProject: string,
  testPath: string,
): boolean {
  if (sourceProject.length === 0) {
    return false;
  }

  const sourceProjectBase = path.posix.basename(sourceProject);
  const sourceParent = path.posix.dirname(sourceProject);
  const testBase = path.posix.basename(testProject);
  const testParent = path.posix.dirname(testProject);
  const lowerSource = sourceProject.toLowerCase();
  const lowerTest = testProject.toLowerCase();
  const lowerSourceBase = sourceProjectBase.toLowerCase();
  const lowerTestBase = testBase.toLowerCase();

  for (const suffix of COMPANION_TEST_PROJECT_SUFFIXES) {
    if (lowerTest === `${lowerSource}${suffix}`) {
      return true;
    }
    if (
      lowerTestBase === `${lowerSourceBase}${suffix}` &&
      (testParent === sourceParent || hasTestDirectorySegment(testParent))
    ) {
      return true;
    }
  }

  const escapedBase = sourceProjectBase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rootScopedTestRe = new RegExp(`^(?:tests|test|specs?|e2e)/${escapedBase}/`, "i");
  if (rootScopedTestRe.test(testPath)) {
    return true;
  }

  return false;
}

function getCommonDirPrefixDepth(pathA: string, pathB: string): number {
  const dirsA = pathA.split("/").slice(0, -1);
  const dirsB = pathB.split("/").slice(0, -1);
  const max = Math.min(dirsA.length, dirsB.length);
  let depth = 0;
  while (depth < max && dirsA[depth] === dirsB[depth]) {
    depth += 1;
  }
  return depth;
}

function isJsTsNamingMatch(sourcePath: string, testPath: string): boolean {
  const sourceStem = getJsTsStem(sourcePath);
  const testStem = getJsTsStem(testPath);
  if (sourceStem.length === 0 || sourceStem !== testStem) {
    return false;
  }

  const sourceDir = path.posix.dirname(sourcePath);
  const testDir = path.posix.dirname(testPath);

  // Same directory sibling: `foo.ts` -> `foo.test.ts` / `foo.spec.ts`
  if (sourceDir === testDir) {
    return true;
  }

  // Sibling `__tests__` directory: `src/foo.ts` -> `src/__tests__/foo.test.ts`
  if (testDir === `${sourceDir}/__tests__` || (sourceDir === "." && testDir === "__tests__")) {
    return true;
  }

  // Generic names (`index`, `utils`, etc.) require strict sibling or mirrored relative path.
  const isGeneric = GENERIC_FILENAMES.has(sourceStem.toLowerCase());
  const sourceProject = getSubprojectRoot(sourcePath);
  const testProject = getSubprojectRoot(testPath);

  if (sourceProject === testProject) {
    const sourceAfterRoot =
      sourceProject.length > 0 ? sourcePath.slice(sourceProject.length + 1) : sourcePath;
    const testAfterRoot =
      testProject.length > 0 ? testPath.slice(testProject.length + 1) : testPath;

    const sourceSubPath = sourceAfterRoot.replace(/^(?:src|lib)\//, "");
    const testSubPath = stripTestSubfolderPrefix(testAfterRoot);
    const sourceSubDir = path.posix.dirname(sourceSubPath);
    const testSubDir = path.posix.dirname(testSubPath);

    if (sourceSubDir === testSubDir) {
      return true;
    }

    if (isGeneric) {
      return false;
    }

    // Same subproject root with flat or categorized test folder: `ts-app/src/a/foo.ts` -> `ts-app/tests/unit/foo.test.ts`.
    return TEST_FOLDER_PREFIX_RE.test(testAfterRoot);
  }

  if (!isCompanionTestRoot(sourceProject, testProject, testPath)) {
    return false;
  }

  const sourceAfterRoot =
    sourceProject.length > 0 ? sourcePath.slice(sourceProject.length + 1) : sourcePath;
  const sourceSubDir = path.posix.dirname(sourceAfterRoot.replace(/^(?:src|lib)\//, ""));

  const testAfterRoot = testProject.length > 0 ? testPath.slice(testProject.length + 1) : testPath;
  const testSubDir = path.posix.dirname(stripTestSubfolderPrefix(testAfterRoot));
  if (sourceSubDir === testSubDir) {
    return true;
  }

  return !isGeneric;
}

function stripCSharpTestSuffix(folderName: string): string {
  const strippedDelimited = folderName.replace(CS_TEST_PROJECT_SUFFIX_RE, "");
  if (strippedDelimited !== folderName) {
    return strippedDelimited;
  }
  return folderName.replace(CS_TEST_PROJECT_PASCAL_SUFFIX_RE, "");
}

function getCSharpProjectName(posixPath: string): string | null {
  const segments = posixPath.split("/");
  const srcIndex = segments.indexOf("src");
  if (srcIndex >= 0 && srcIndex + 1 < segments.length - 1) {
    return segments[srcIndex + 1] ?? null;
  }
  const testsIndex = segments.findIndex((segment) => /^(?:tests|test|specs?|e2e)$/i.test(segment));
  if (testsIndex >= 0) {
    let idx = testsIndex + 1;
    while (idx < segments.length - 1 && CS_TEST_CATEGORY_SEGMENT_RE.test(segments[idx] ?? "")) {
      idx += 1;
    }
    if (idx < segments.length - 1) {
      const testProj = segments[idx] ?? "";
      return stripCSharpTestSuffix(testProj) || null;
    }
  }
  if (segments.length >= 2) {
    const first = segments[0] ?? "";
    const stripped = stripCSharpTestSuffix(first);
    return stripped || null;
  }
  return null;
}

function isCSharpSubprojectCompatible(
  sourcePath: string,
  testPath: string,
  csprojCompat: boolean | null = null,
): boolean {
  if (csprojCompat !== null) {
    return csprojCompat;
  }

  const sourceProj = getCSharpProjectName(sourcePath);
  const testProj = getCSharpProjectName(testPath);
  if (sourceProj !== null && testProj !== null) {
    return sourceProj.toLowerCase() === testProj.toLowerCase();
  }

  const sourceRoot = getSubprojectRoot(sourcePath);
  const testRoot = getSubprojectRoot(testPath);
  if (sourceRoot !== testRoot && getCommonDirPrefixDepth(sourcePath, testPath) === 0) {
    return false;
  }

  return true;
}

function isCSharpNamingMatch(
  sourcePath: string,
  testPath: string,
  csprojCompat: boolean | null = null,
): boolean {
  const sourceStem = path.posix.basename(sourcePath, ".cs");
  const testBaseStem = getCSharpTestBaseStem(testPath);
  if (testBaseStem === null || sourceStem !== testBaseStem) {
    return false;
  }

  const sourceDir = path.posix.dirname(sourcePath);
  const testDir = path.posix.dirname(testPath);
  if (sourceDir === testDir) {
    return true;
  }

  return isCSharpSubprojectCompatible(sourcePath, testPath, csprojCompat);
}

function parseJsTsImports(content: string): ParsedJsTsImports {
  const stripped = stripCommentsAndStrings(content, true);
  const specifiers: string[] = [];
  const nonRelativeNamedImports = new Set<string>();

  // Static `import ... from "specifier"` / `export ... from "specifier"`.
  // Skip `import type` and `export type` so type-only imports do not create false links.
  const fromImportRe = /\b(import|export)\s+(type\s+)?([^;]*?)\s+from\s+["']([^"']+)["']/g;
  for (const match of stripped.matchAll(fromImportRe)) {
    const isTypeOnly = match[2] !== undefined;
    const clause = match[3] ?? "";
    const specifier = match[4];
    if (isTypeOnly || !specifier) {
      continue;
    }

    // Also skip brace-only imports where every item is marked `type` (e.g. `import { type Foo } from ...`).
    const namedMatch = /^\{([\s\S]*)\}$/.exec(clause.trim());
    if (namedMatch) {
      const items = (namedMatch[1] ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      const runtimeItems = items.filter((item) => !/^type\s+/.test(item));
      if (items.length > 0 && runtimeItems.length === 0) {
        continue;
      }
      if (!specifier.startsWith(".")) {
        for (const item of runtimeItems) {
          const importedName = item.split(/\s+as\s+/i)[0]?.trim();
          if (
            importedName &&
            importedName.length >= 5 &&
            !GENERIC_SYMBOLS.has(importedName.toLowerCase())
          ) {
            nonRelativeNamedImports.add(importedName);
          }
        }
      }
    }

    specifiers.push(specifier);
  }

  // Dynamic `import("specifier")` and CommonJS `require("specifier")`.
  const dynamicImportRe = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of stripped.matchAll(dynamicImportRe)) {
    const specifier = match[1];
    if (specifier) {
      specifiers.push(specifier);
    }
  }

  return { specifiers, nonRelativeNamedImports };
}

function resolveCandidateWithExtensions(
  resolvedBase: string,
  sourceSet: ReadonlySet<string>,
): string[] {
  const matches = new Set<string>();
  const normalizedBase = path.posix.normalize(resolvedBase).replace(/^(?:\.\/)+/, "");

  if (sourceSet.has(normalizedBase)) {
    matches.add(normalizedBase);
    return [...matches];
  }

  const ext = path.posix.extname(normalizedBase).toLowerCase();
  const remaps = JS_TS_EXTENSION_REMAPS[ext];
  if (remaps) {
    const withoutExt = normalizedBase.slice(0, -ext.length);
    for (const candidateExt of remaps) {
      const candidate = `${withoutExt}${candidateExt}`;
      if (sourceSet.has(candidate)) {
        matches.add(candidate);
        return [...matches];
      }
    }
  }

  if (ext.length === 0) {
    for (const candidateExt of JS_TS_EXTENSIONS) {
      const direct = `${normalizedBase}${candidateExt}`;
      if (sourceSet.has(direct)) {
        matches.add(direct);
        return [...matches];
      }
    }
    for (const candidateExt of JS_TS_EXTENSIONS) {
      const indexCandidate = `${normalizedBase}/index${candidateExt}`;
      if (sourceSet.has(indexCandidate)) {
        matches.add(indexCandidate);
        return [...matches];
      }
    }
  }

  return [...matches];
}

function resolveWorkspacePackageImport(
  specifier: string,
  workspacePackageMap: ReadonlyMap<string, string>,
  sourceSet: ReadonlySet<string>,
): { targets: string[]; matchedPackageRoot: string | null } {
  let matchedName: string | null = null;
  let matchedRoot: string | null = null;

  for (const [pkgName, pkgRoot] of workspacePackageMap) {
    if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) {
      if (matchedName === null || pkgName.length > matchedName.length) {
        matchedName = pkgName;
        matchedRoot = pkgRoot;
      }
    }
  }

  if (matchedName === null || matchedRoot === null) {
    return { targets: [], matchedPackageRoot: null };
  }

  if (specifier === matchedName) {
    return { targets: [], matchedPackageRoot: matchedRoot };
  }

  const subpath = specifier.slice(matchedName.length + 1);
  if (subpath.length === 0) {
    return { targets: [], matchedPackageRoot: matchedRoot };
  }

  const directBase = matchedRoot.length > 0 ? `${matchedRoot}/${subpath}` : subpath;
  const directMatches = resolveCandidateWithExtensions(directBase, sourceSet);
  if (directMatches.length > 0) {
    return { targets: directMatches, matchedPackageRoot: matchedRoot };
  }

  const srcBase = matchedRoot.length > 0 ? `${matchedRoot}/src/${subpath}` : `src/${subpath}`;
  const srcMatches = resolveCandidateWithExtensions(srcBase, sourceSet);
  return { targets: srcMatches, matchedPackageRoot: matchedRoot };
}

function buildWorkspacePackageMap(
  workspaceRoot: string,
  sourceFiles: readonly string[],
): Map<string, string> {
  const map = new Map<string, string>();
  const candidateRoots = new Set<string>([""]);
  for (const file of sourceFiles) {
    candidateRoots.add(getSubprojectRoot(file));
  }

  for (const relRoot of candidateRoots) {
    const pkgRel = relRoot.length > 0 ? `${relRoot}/package.json` : "package.json";
    const content = readTextSafe(workspaceRoot, pkgRel);
    if (content === null) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(content);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "name" in parsed &&
        typeof parsed.name === "string" &&
        parsed.name.trim().length > 0
      ) {
        map.set(parsed.name.trim(), relRoot);
      }
    } catch {
      // Ignore malformed package.json files during import resolution.
    }
  }

  return map;
}

function findEnclosingCsproj(
  workspaceRoot: string,
  fileRelPath: string,
  dirCache: Map<string, string | null>,
): string | null {
  let dir = path.posix.dirname(fileRelPath);
  if (dir === ".") {
    dir = "";
  }
  const visited: string[] = [];

  while (true) {
    const cached = dirCache.get(dir);
    if (cached !== undefined) {
      for (const v of visited) {
        dirCache.set(v, cached);
      }
      return cached;
    }
    visited.push(dir);

    const absDir = dir.length > 0 ? path.join(workspaceRoot, dir) : workspaceRoot;
    let found: string | null = null;
    try {
      const entries = readdirSync(absDir, { withFileTypes: true });
      const csprojs = entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".csproj"))
        .map((entry) => entry.name)
        .sort();
      if (csprojs[0] !== undefined) {
        found = dir.length > 0 ? `${dir}/${csprojs[0]}` : csprojs[0];
      }
    } catch {
      // Missing directory in virtual path tests.
    }

    if (found !== null) {
      for (const v of visited) {
        dirCache.set(v, found);
      }
      return found;
    }

    if (dir.length === 0) {
      for (const v of visited) {
        dirCache.set(v, null);
      }
      return null;
    }

    const parent = path.posix.dirname(dir);
    dir = parent === "." ? "" : parent;
  }
}

function buildCsprojCompatibilityChecker(
  workspaceRoot: string,
  csSources: readonly string[],
  csTests: readonly string[],
): (sourcePath: string, testPath: string) => boolean | null {
  const dirCache = new Map<string, string | null>();
  const refGraph = new Map<string, string[]>();
  const transitiveCache = new Map<string, Set<string>>();

  const loadRefsRecursive = (csprojRelPath: string): void => {
    const key = csprojRelPath.toLowerCase();
    if (refGraph.has(key)) {
      return;
    }
    const xml = readTextSafe(workspaceRoot, csprojRelPath);
    if (xml === null) {
      refGraph.set(key, []);
      return;
    }
    const refs = parseCsprojProjectReferences(csprojRelPath, xml);
    refGraph.set(key, refs);
    for (const ref of refs) {
      loadRefsRecursive(ref);
    }
  };

  for (const testFile of csTests) {
    const testCsproj = findEnclosingCsproj(workspaceRoot, testFile, dirCache);
    if (testCsproj !== null) {
      loadRefsRecursive(testCsproj);
    }
  }
  for (const sourceFile of csSources) {
    const sourceCsproj = findEnclosingCsproj(workspaceRoot, sourceFile, dirCache);
    if (sourceCsproj !== null && !refGraph.has(sourceCsproj.toLowerCase())) {
      loadRefsRecursive(sourceCsproj);
    }
  }

  return (sourcePath: string, testPath: string): boolean | null => {
    const testCsproj = findEnclosingCsproj(workspaceRoot, testPath, dirCache);
    const sourceCsproj = findEnclosingCsproj(workspaceRoot, sourcePath, dirCache);
    if (testCsproj === null || sourceCsproj === null) {
      return null;
    }
    const testLower = testCsproj.toLowerCase();
    const sourceLower = sourceCsproj.toLowerCase();
    if (testLower === sourceLower) {
      return true;
    }

    let transitive = transitiveCache.get(testLower);
    if (!transitive) {
      transitive = new Set(
        [...collectTransitiveProjectReferences(testLower, refGraph)].map((p) => p.toLowerCase()),
      );
      transitiveCache.set(testLower, transitive);
    }

    if (transitive.size === 0) {
      return null;
    }

    return transitive.has(sourceLower);
  };
}

function resolveJsTsSpecifier(
  testFile: string,
  specifier: string,
  sourceSet: ReadonlySet<string>,
  sourceByStemSuffix: ReadonlyMap<string, string[]>,
): string[] {
  const testDir = path.posix.dirname(testFile);

  if (specifier.startsWith(".")) {
    const resolvedBase = path.posix.normalize(path.posix.join(testDir, specifier));
    return resolveCandidateWithExtensions(resolvedBase, sourceSet);
  }

  // Handle common alias specifiers (`@/foo/bar.js`, `~/foo/bar`, `#/foo/bar`) via suffix match.
  const aliasCleaned = specifier
    .replace(/^[@~#]\//, "")
    .replace(JS_TS_EXT_RE, "")
    .replace(/\\/g, "/");
  if (aliasCleaned.length === 0 || !aliasCleaned.includes("/")) {
    // Skip bare package imports like `vitest`, `node:fs`, `zod`.
    return [];
  }

  const candidates = sourceByStemSuffix.get(aliasCleaned);
  if (!candidates || candidates.length === 0) {
    return [];
  }
  if (candidates.length === 1) {
    return [...candidates];
  }

  const testRoot = getSubprojectRoot(testFile);
  const sameRoot = candidates.filter((candidate) => getSubprojectRoot(candidate) === testRoot);
  return sameRoot.length === 1 ? sameRoot : [];
}

function extractJsTsExports(content: string): Set<string> {
  const exports = new Set<string>();
  const stripped = stripCommentsAndStrings(content, false);
  const exportRe =
    /\bexport\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  for (const match of stripped.matchAll(exportRe)) {
    const name = match[1];
    if (name && name.length >= 5 && !GENERIC_SYMBOLS.has(name.toLowerCase())) {
      exports.add(name);
    }
  }
  return exports;
}

function parseCSharpFileInfo(content: string): CSharpFileInfo {
  const stripped = stripCommentsAndStrings(content, false);
  const namespaces = new Set<string>();
  const declaredTypes: string[] = [];

  for (const match of stripped.matchAll(/\bnamespace\s+([A-Za-z_][\w.]*)/g)) {
    const ns = match[1];
    if (ns) {
      namespaces.add(ns);
    }
  }

  for (const match of stripped.matchAll(/\b(?:class|record|struct)\s+([A-Za-z_]\w*)/g)) {
    const typeName = match[1];
    if (typeName && typeName.length >= 4 && !GENERIC_SYMBOLS.has(typeName.toLowerCase())) {
      declaredTypes.push(typeName);
    }
  }

  return { namespaces, declaredTypes };
}

function extractCSharpUsings(content: string): Set<string> {
  const stripped = stripCommentsAndStrings(content, false);
  const usings = new Set<string>();
  for (const match of stripped.matchAll(/\busing\s+(?:static\s+)?([A-Za-z_][\w.]*)\s*;/g)) {
    const ns = match[1];
    if (ns) {
      usings.add(ns);
    }
  }
  for (const match of stripped.matchAll(/\bnamespace\s+([A-Za-z_][\w.]*)/g)) {
    const ns = match[1];
    if (ns) {
      usings.add(ns);
    }
  }
  return usings;
}

function buildJsTsSuffixIndex(sourceFiles: readonly string[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const file of sourceFiles) {
    if (detectLanguage(file) !== "js-ts") {
      continue;
    }
    const withoutExt = file.replace(JS_TS_EXT_RE, "");
    const segments = withoutExt.split("/");
    for (let start = 0; start < segments.length; start += 1) {
      const suffix = segments.slice(start).join("/");
      let list = index.get(suffix);
      if (!list) {
        list = [];
        index.set(suffix, list);
      }
      list.push(file);
    }
  }
  return index;
}

/**
 * Returns true if the given workspace-relative path represents a test file under
 * supported Node/TS or .NET naming and directory conventions:
 * - `*.test.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`
 * - `*.spec.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`
 * - JS/TS files under `__tests__/`, `tests/`, `test/`, `spec/`, `specs/`, `e2e/`
 * - `*Tests.cs`, `*Test.cs`, `*Specs.cs`, `*Spec.cs` (case-sensitive)
 * - C# files under `tests/`, `test/`, `spec/`, `specs/`, `e2e/`, `*.Tests/`, `*.UnitTests/`, etc.
 */
function buildDartPackageMap(
  workspaceRoot: string,
  dartFiles: readonly string[],
): Map<string, string> {
  const map = new Map<string, string>();
  const candidateRoots = new Set<string>([""]);
  for (const file of dartFiles) {
    const segments = file.split("/");
    const markerIdx = segments.findIndex(
      (seg) => seg === "lib" || seg === "test" || seg === "integration_test",
    );
    if (markerIdx > 0) {
      candidateRoots.add(segments.slice(0, markerIdx).join("/"));
    } else if (markerIdx === 0) {
      candidateRoots.add("");
    }
  }

  for (const relRoot of candidateRoots) {
    const pubspecRel = relRoot.length > 0 ? `${relRoot}/pubspec.yaml` : "pubspec.yaml";
    const content = readTextSafe(workspaceRoot, pubspecRel);
    if (content === null) {
      continue;
    }
    const nameMatch = /^name\s*:\s*["']?([A-Za-z0-9_.-]+)["']?/m.exec(content);
    const pkgName = nameMatch?.[1]?.trim();
    if (pkgName) {
      map.set(pkgName, relRoot);
    }
  }
  return map;
}

function getDartProjectRoot(posixPath: string): string {
  const segments = posixPath.split("/");
  const idx = segments.findIndex(
    (seg) => seg === "lib" || seg === "test" || seg === "integration_test",
  );
  if (idx > 0) {
    return segments.slice(0, idx).join("/");
  }
  return "";
}

function isDartMirrorMatch(sourcePath: string, testPath: string): boolean {
  const sourceRoot = getDartProjectRoot(sourcePath);
  const testRoot = getDartProjectRoot(testPath);
  if (sourceRoot !== testRoot) {
    return false;
  }
  const sourceAfter = sourceRoot.length > 0 ? sourcePath.slice(sourceRoot.length + 1) : sourcePath;
  const testAfter = testRoot.length > 0 ? testPath.slice(testRoot.length + 1) : testPath;
  if (!sourceAfter.startsWith("lib/") || !sourceAfter.endsWith(".dart")) {
    return false;
  }
  const libSubpath = sourceAfter.slice("lib/".length, -".dart".length);
  const expectedTest = `test/${libSubpath}_test.dart`;
  const expectedIntegrationTest = `integration_test/${libSubpath}_test.dart`;
  return testAfter === expectedTest || testAfter === expectedIntegrationTest;
}

function parseDartImports(content: string): string[] {
  const stripped = stripCommentsAndStrings(content, true);
  const specifiers: string[] = [];
  const importRe = /\bimport\s+["']([^"']+\.dart)["']/g;
  for (const match of stripped.matchAll(importRe)) {
    const spec = match[1];
    if (spec) {
      specifiers.push(spec);
    }
  }
  return specifiers;
}

export function isTestFile(relativePath: string): boolean {
  const normalized = normalizePosix(relativePath);
  if (normalized.length === 0) {
    return false;
  }

  if (
    JS_TS_TEST_FILE_RE.test(normalized) ||
    CS_TEST_FILE_RE.test(normalized) ||
    DART_TEST_FILE_RE.test(normalized)
  ) {
    return true;
  }

  if (JS_TS_EXT_RE.test(normalized) && JS_TS_DIR_TEST_RE.test(normalized)) {
    return true;
  }

  if (/\.cs$/i.test(normalized) && CS_DIR_TEST_RE.test(normalized)) {
    return true;
  }

  if (/\.dart$/i.test(normalized) && DART_DIR_TEST_RE.test(normalized)) {
    return true;
  }

  return false;
}

/**
 * Links source files to unit and integration test files by combining:
 * 1. Naming/sibling/subproject convention matching.
 * 2. Fast static import & symbol-name reference scanning across test files.
 *
 * Returns a `Map` keyed by normalized POSIX source file path, with sorted, deduplicated
 * arrays of normalized POSIX test file paths (empty array `[]` when no test links found).
 */
export function linkTestFiles(
  workspaceRoot: string,
  sourceFiles: readonly string[],
  allTestFiles: readonly string[],
): Map<string, string[]> {
  const normalizedSources = [
    ...new Set(sourceFiles.map(normalizePosix).filter((p) => p.length > 0)),
  ];
  const normalizedTests = [
    ...new Set(allTestFiles.map(normalizePosix).filter((p) => p.length > 0)),
  ];

  const links = new Map<string, Set<string>>();
  for (const source of normalizedSources) {
    links.set(source, new Set<string>());
  }

  const addLink = (source: string, test: string): void => {
    if (source === test) {
      return;
    }
    const set = links.get(source);
    if (set) {
      set.add(test);
    }
  };

  const sourceSet = new Set(normalizedSources);
  const jsTsSuffixIndex = buildJsTsSuffixIndex(normalizedSources);

  // Partition sources & tests by language.
  const jsTsSources = normalizedSources.filter((f) => detectLanguage(f) === "js-ts");
  const csSources = normalizedSources.filter((f) => detectLanguage(f) === "csharp");
  const dartSources = normalizedSources.filter((f) => detectLanguage(f) === "dart");
  const jsTsTests = normalizedTests.filter((f) => detectLanguage(f) === "js-ts");
  const csTests = normalizedTests.filter((f) => detectLanguage(f) === "csharp");
  const dartTests = normalizedTests.filter((f) => detectLanguage(f) === "dart");

  const checkCsprojCompat =
    csSources.length > 0 && csTests.length > 0
      ? buildCsprojCompatibilityChecker(workspaceRoot, csSources, csTests)
      : () => null;

  // 1. Naming / sibling convention matching.
  for (const source of jsTsSources) {
    for (const test of jsTsTests) {
      if (isJsTsNamingMatch(source, test)) {
        addLink(source, test);
      }
    }
  }

  for (const source of csSources) {
    for (const test of csTests) {
      if (isCSharpNamingMatch(source, test, checkCsprojCompat(source, test))) {
        addLink(source, test);
      }
    }
  }

  // 2. Static import / symbol reference scanning across JS/TS test files.
  const workspacePackageMap =
    jsTsSources.length > 0 && jsTsTests.length > 0
      ? buildWorkspacePackageMap(workspaceRoot, jsTsSources)
      : new Map<string, string>();
  const jsTsExportIndex = new Map<string, string[]>();
  let jsTsExportIndexBuilt = false;
  const ensureJsTsExportIndex = (): Map<string, string[]> => {
    if (jsTsExportIndexBuilt) {
      return jsTsExportIndex;
    }
    jsTsExportIndexBuilt = true;
    for (const source of jsTsSources) {
      const content = readTextSafe(workspaceRoot, source);
      if (content === null) {
        continue;
      }
      for (const exportedSymbol of extractJsTsExports(content)) {
        let list = jsTsExportIndex.get(exportedSymbol);
        if (!list) {
          list = [];
          jsTsExportIndex.set(exportedSymbol, list);
        }
        list.push(source);
      }
    }
    return jsTsExportIndex;
  };

  for (const test of jsTsTests) {
    const content = readTextSafe(workspaceRoot, test);
    if (content === null) {
      continue;
    }

    const { specifiers, nonRelativeNamedImports } = parseJsTsImports(content);
    const importedPackageRoots = new Set<string>();
    for (const specifier of specifiers) {
      const pkgImport = resolveWorkspacePackageImport(specifier, workspacePackageMap, sourceSet);
      if (pkgImport.matchedPackageRoot !== null) {
        importedPackageRoots.add(pkgImport.matchedPackageRoot);
        for (const target of pkgImport.targets) {
          addLink(target, test);
        }
        continue;
      }

      const targets = resolveJsTsSpecifier(test, specifier, sourceSet, jsTsSuffixIndex);
      for (const target of targets) {
        addLink(target, test);
      }
    }

    if (nonRelativeNamedImports.size > 0) {
      const exportIndex = ensureJsTsExportIndex();
      const testRoot = getSubprojectRoot(test);
      const isDedicatedTestRoot = hasTestDirectorySegment(testRoot);
      for (const importedSymbol of nonRelativeNamedImports) {
        const candidates = exportIndex.get(importedSymbol);
        if (!candidates) {
          continue;
        }
        const sameRoot = candidates.filter(
          (candidate) => getSubprojectRoot(candidate) === testRoot,
        );
        if (sameRoot.length === 1 && sameRoot[0] !== undefined) {
          addLink(sameRoot[0], test);
          continue;
        }
        if (importedPackageRoots.size > 0) {
          const fromImportedPkg = candidates.filter((candidate) =>
            importedPackageRoots.has(getSubprojectRoot(candidate)),
          );
          if (fromImportedPkg.length === 1 && fromImportedPkg[0] !== undefined) {
            addLink(fromImportedPkg[0], test);
            continue;
          }
        }
        const companionCandidates = candidates.filter((candidate) =>
          isCompanionTestRoot(getSubprojectRoot(candidate), testRoot, test),
        );
        if (companionCandidates.length === 1 && companionCandidates[0] !== undefined) {
          addLink(companionCandidates[0], test);
          continue;
        }
        if (isDedicatedTestRoot && candidates.length === 1 && candidates[0] !== undefined) {
          addLink(candidates[0], test);
        }
      }
    }
  }

  // 3. Static type/symbol reference scanning across C# test files.
  if (csSources.length > 0 && csTests.length > 0) {
    const csSourceInfo = new Map<string, CSharpFileInfo>();
    for (const source of csSources) {
      const content = readTextSafe(workspaceRoot, source);
      if (content === null) {
        continue;
      }
      csSourceInfo.set(source, parseCSharpFileInfo(content));
    }

    for (const test of csTests) {
      const content = readTextSafe(workspaceRoot, test);
      if (content === null) {
        continue;
      }
      const stripped = stripCommentsAndStrings(content, false);
      const testUsings = extractCSharpUsings(content);
      const identifiers = new Set<string>();
      for (const match of stripped.matchAll(/\b([A-Za-z_]\w*)\b/g)) {
        const ident = match[1];
        if (ident) {
          identifiers.add(ident);
        }
      }

      for (const source of csSources) {
        if (!isCSharpSubprojectCompatible(source, test, checkCsprojCompat(source, test))) {
          continue;
        }
        const info = csSourceInfo.get(source);
        if (!info || info.declaredTypes.length === 0) {
          continue;
        }

        // Require namespace compatibility when the source file declares a namespace.
        if (info.namespaces.size > 0) {
          let namespaceMatches = false;
          for (const ns of info.namespaces) {
            if (testUsings.has(ns)) {
              namespaceMatches = true;
              break;
            }
            for (const testUsing of testUsings) {
              if (testUsing.startsWith(`${ns}.`)) {
                namespaceMatches = true;
                break;
              }
            }
            if (namespaceMatches) {
              break;
            }
          }
          if (!namespaceMatches) {
            continue;
          }
        }

        for (const declaredType of info.declaredTypes) {
          if (identifiers.has(declaredType)) {
            addLink(source, test);
            break;
          }
        }
      }
    }
  }

  // 4. Dart/Flutter mirrored paths (`lib/foo.dart` <-> `test/foo_test.dart`) & `import` scanning.
  if (dartSources.length > 0 && dartTests.length > 0) {
    for (const source of dartSources) {
      for (const test of dartTests) {
        if (isDartMirrorMatch(source, test)) {
          addLink(source, test);
        }
      }
    }

    const dartPkgMap = buildDartPackageMap(workspaceRoot, [...dartSources, ...dartTests]);
    for (const test of dartTests) {
      const content = readTextSafe(workspaceRoot, test);
      if (content === null) {
        continue;
      }
      const testDir = path.posix.dirname(test);
      for (const specifier of parseDartImports(content)) {
        if (specifier.startsWith("package:")) {
          const rest = specifier.slice("package:".length);
          const slashIdx = rest.indexOf("/");
          if (slashIdx <= 0) {
            continue;
          }
          const pkgName = rest.slice(0, slashIdx);
          const subPath = rest.slice(slashIdx + 1);
          const pkgRoot = dartPkgMap.get(pkgName);
          if (pkgRoot !== undefined) {
            const candidate = pkgRoot.length > 0 ? `${pkgRoot}/lib/${subPath}` : `lib/${subPath}`;
            if (sourceSet.has(candidate)) {
              addLink(candidate, test);
            }
          }
          continue;
        }
        if (specifier.startsWith(".")) {
          const resolved = normalizePosix(path.posix.join(testDir, specifier));
          if (sourceSet.has(resolved)) {
            addLink(resolved, test);
          }
        }
      }
    }
  }

  const result = new Map<string, string[]>();
  for (const [source, testSet] of links) {
    result.set(
      source,
      [...testSet].sort((a, b) => a.localeCompare(b)),
    );
  }
  return result;
}
