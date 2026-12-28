import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { CoverageReportFormat, Ecosystem } from "@ata/shared";
import { evaluateExclusion, toPosixPath } from "./exclusions.js";
import {
  hasTestDirectorySegment,
  isDotNetTestCsproj,
  isDotNetTestSupportCsproj,
} from "./project-layout.js";

const SKIPPED_DIRS = new Set([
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
  ".symlinks",
  ".pub-cache",
]);

const SKIPPED_COVERAGE_SUBDIRS = new Set(["lcov-report", "html", "node_modules", ".git"]);

const NODE_TS_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const DOTNET_SOURCE_EXTENSIONS = new Set([".cs"]);
const DART_SOURCE_EXTENSIONS = new Set([".dart"]);

const MAX_HEURISTIC_READ_BYTES = 1024 * 1024;
const MAX_REPORT_SNIFF_BYTES = 64 * 1024;

export interface DetectedProject {
  /** Workspace-relative POSIX directory path (`"."` for the workspace root). */
  path: string;
  /** Project name from `package.json` or manifest/directory basename. */
  name: string;
  ecosystem: Ecosystem;
  /** Manifest files found in this directory (e.g., `["package.json", "tsconfig.json"]`, `["DotNetApi.sln"]`, `["pubspec.yaml"]`). */
  manifests: string[];
  /** True when the directory is classified as a test-only project (dedicated test folder or test-only .NET project). */
  isTestProject?: boolean;
  /** True when a `flutter-dart` project depends on the Flutter SDK. */
  isFlutter?: boolean;
}

export interface DiscoveredReport {
  /** Resolved absolute filesystem path to the report file. */
  path: string;
  /** Workspace-relative POSIX path when inside the workspace, otherwise normalized path. */
  relativePath: string;
  format: CoverageReportFormat;
  ecosystem: Ecosystem;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ExcludedSourceFile {
  path: string;
  ecosystem: Ecosystem;
  reason: string;
}

export interface DetectWorkspaceOptions {
  /**
   * Explicit coverage report paths (files, directories such as `golden-reports`, or simple
   * `dir/*` globs), resolved relative to `workspacePath` when not absolute.
   */
  reportPaths?: readonly string[];
  /** Extra POSIX glob patterns to exclude from `sourceFiles`. */
  extraExcludePatterns?: readonly string[];
}

export interface WorkspaceDetectionResult {
  workspacePath: string;
  ecosystems: Ecosystem[];
  projects: DetectedProject[];
  /** Non-excluded workspace-relative POSIX source file paths. */
  sourceFiles: string[];
  /** Source files excluded by default or configured noise filters. */
  excludedFiles: ExcludedSourceFile[];
  reports: DiscoveredReport[];
  warnings: string[];
}

function safeReadTextPrefix(filePath: string, maxBytes: number): string | undefined {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size > maxBytes) {
      return undefined;
    }
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function safeReadPackageName(packageJsonPath: string, fallback: string): string {
  try {
    const raw = readFileSync(packageJsonPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "name" in parsed &&
      typeof parsed.name === "string" &&
      parsed.name.trim().length > 0
    ) {
      return parsed.name.trim();
    }
  } catch {
    // Fall back to directory basename.
  }
  return fallback;
}

function parsePubspecMetadata(
  pubspecPath: string,
  fallbackName: string,
): { name: string; isFlutter: boolean } {
  const content = safeReadTextPrefix(pubspecPath, MAX_HEURISTIC_READ_BYTES);
  if (!content) {
    return { name: fallbackName, isFlutter: false };
  }
  const nameMatch = /^name\s*:\s*["']?([A-Za-z0-9_.-]+)["']?/m.exec(content);
  const name = nameMatch?.[1]?.trim() || fallbackName;
  const isFlutter =
    /^\s*sdk\s*:\s*["']?flutter["']?\s*$/m.test(content) ||
    /^flutter\s*:/m.test(content) ||
    /^\s*flutter_test\s*:/m.test(content);
  return { name, isFlutter };
}

function isIstanbulJson(parsed: unknown): boolean {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  const entries = Object.values(parsed);
  if (entries.length === 0) {
    return false;
  }
  const first = entries[0];
  if (typeof first !== "object" || first === null) {
    return false;
  }
  return "statementMap" in first && "fnMap" in first && "branchMap" in first;
}

function isCoverletJson(parsed: unknown): boolean {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0) {
    return false;
  }
  for (const [moduleKey, moduleValue] of entries) {
    if (typeof moduleValue !== "object" || moduleValue === null || Array.isArray(moduleValue)) {
      continue;
    }
    if (moduleKey.endsWith(".dll")) {
      return true;
    }
    for (const fileValue of Object.values(moduleValue)) {
      if (typeof fileValue !== "object" || fileValue === null || Array.isArray(fileValue)) {
        continue;
      }
      for (const classValue of Object.values(fileValue)) {
        if (typeof classValue !== "object" || classValue === null || Array.isArray(classValue)) {
          continue;
        }
        for (const methodValue of Object.values(classValue)) {
          if (
            typeof methodValue === "object" &&
            methodValue !== null &&
            ("Lines" in methodValue || "Branches" in methodValue)
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * Detects a coverage report format from its filename and optional content preview.
 */
export function detectReportFormat(
  filePath: string,
  content?: string,
): CoverageReportFormat | null {
  const baseName = path.basename(filePath).toLowerCase();

  if (baseName === "lcov.info" || baseName.endsWith(".lcov") || baseName.endsWith(".info")) {
    if (content === undefined || /^(?:TN:|SF:|DA:|BRDA:|end_of_record)/m.test(content)) {
      return "lcov";
    }
  }

  if (baseName.endsWith(".cobertura.xml") || baseName.includes("cobertura")) {
    if (baseName.endsWith(".xml")) {
      return "cobertura-xml";
    }
  }

  if (baseName.endsWith(".xml")) {
    if (content !== undefined && /<coverage[\s>]/i.test(content)) {
      return "cobertura-xml";
    }
  }

  if (baseName === "coverage-final.json") {
    return "istanbul-json";
  }

  if (baseName.endsWith(".json")) {
    if (content !== undefined) {
      try {
        const parsed: unknown = JSON.parse(content);
        if (isIstanbulJson(parsed)) {
          return "istanbul-json";
        }
        if (isCoverletJson(parsed)) {
          return "coverlet-json";
        }
      } catch {
        return null;
      }
    }
    if (baseName === "coverage.json") {
      return "coverlet-json";
    }
  }

  if (content !== undefined && /^(?:TN:|SF:)/m.test(content)) {
    return "lcov";
  }

  return null;
}

/**
 * Detects the ecosystem (`node-ts` | `dotnet`) associated with a coverage report.
 */
export function detectReportEcosystem(
  filePath: string,
  format: CoverageReportFormat,
  content?: string,
): Ecosystem {
  if (format === "istanbul-json") {
    return "node-ts";
  }
  if (format === "coverlet-json") {
    return "dotnet";
  }
  if (format === "lcov") {
    if (content !== undefined) {
      const sfLines = [...content.matchAll(/^SF:(.+)$/gm)].map((m) => (m[1] ?? "").trim());
      if (sfLines.length > 0 && sfLines.some((sf) => sf.endsWith(".dart"))) {
        return "flutter-dart";
      }
      if (sfLines.length > 0 && sfLines.every((sf) => sf.endsWith(".cs"))) {
        return "dotnet";
      }
    }
    return "node-ts";
  }

  // Cobertura XML can come from either ecosystem; inspect file references first.
  if (content !== undefined) {
    if (/filename="[^"]*\.cs"/i.test(content) || /\.csproj|\.dll/i.test(content)) {
      return "dotnet";
    }
    if (/filename="[^"]*\.(?:[cm]?[tj]sx?)"/i.test(content)) {
      return "node-ts";
    }
  }

  const normalized = toPosixPath(filePath).toLowerCase();
  if (normalized.includes("testresults/") || normalized.includes("dotnet")) {
    return "dotnet";
  }
  return "node-ts";
}

function toRelativePosix(workspacePath: string, absolutePath: string): string {
  const rel = path.relative(workspacePath, absolutePath);
  if (rel === "") {
    return ".";
  }
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return toPosixPath(absolutePath);
  }
  return toPosixPath(rel);
}

function inspectReportFile(workspacePath: string, absolutePath: string): DiscoveredReport | null {
  let stats: import("node:fs").Stats;
  try {
    stats = statSync(absolutePath);
    if (!stats.isFile()) {
      return null;
    }
  } catch {
    return null;
  }

  const ext = path.extname(absolutePath).toLowerCase();
  const readLimit = ext === ".json" ? MAX_HEURISTIC_READ_BYTES : MAX_REPORT_SNIFF_BYTES;
  const content = safeReadTextPrefix(absolutePath, readLimit);
  const format = detectReportFormat(absolutePath, content);
  if (format === null) {
    return null;
  }

  const ecosystem = detectReportEcosystem(absolutePath, format, content);
  return {
    path: absolutePath,
    relativePath: toRelativePosix(workspacePath, absolutePath),
    format,
    ecosystem,
    mtimeMs: stats.mtimeMs,
    sizeBytes: stats.size,
  };
}

function isCoverageReportFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower === "coverage-final.json" ||
    lower === "lcov.info" ||
    lower.endsWith(".lcov") ||
    lower === "cobertura-coverage.xml" ||
    lower === "coverage.cobertura.xml" ||
    lower.endsWith(".cobertura.xml") ||
    lower === "coverage.json"
  );
}

function isTestResultsReportFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return (
    lower === "coverage.cobertura.xml" ||
    lower === "cobertura-coverage.xml" ||
    lower.endsWith(".cobertura.xml") ||
    lower === "coverage.json" ||
    lower === "lcov.info" ||
    lower.endsWith(".lcov") ||
    lower === "coverage-final.json"
  );
}

function walkCoverageDir(rootDir: string, maxDepth = 6, currentDepth = 0): string[] {
  if (currentDepth > maxDepth) {
    return [];
  }
  const results: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_COVERAGE_SUBDIRS.has(entry.name.toLowerCase())) {
        results.push(...walkCoverageDir(fullPath, maxDepth, currentDepth + 1));
      }
    } else if (entry.isFile() && isCoverageReportFileName(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function walkTestResultsDir(rootDir: string, maxDepth = 8, currentDepth = 0): string[] {
  if (currentDepth > maxDepth) {
    return [];
  }
  const results: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTestResultsDir(fullPath, maxDepth, currentDepth + 1));
    } else if (entry.isFile() && isTestResultsReportFileName(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function walkForFiles(rootDir: string, maxDepth = 10, currentDepth = 0): string[] {
  if (currentDepth > maxDepth) {
    return [];
  }
  const results: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkForFiles(fullPath, maxDepth, currentDepth + 1));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function expandExplicitReportPath(workspacePath: string, spec: string): string[] {
  const normalizedSpec = toPosixPath(spec);

  // Support simple trailing `dir/*` expansion (e.g., `golden-reports/*`).
  if (normalizedSpec.endsWith("/*")) {
    const dirSpec = normalizedSpec.slice(0, -2);
    const resolvedDir = path.isAbsolute(dirSpec) ? dirSpec : path.resolve(workspacePath, dirSpec);
    try {
      if (!statSync(resolvedDir).isDirectory()) {
        return [];
      }
      return readdirSync(resolvedDir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(resolvedDir, entry.name))
        .sort();
    } catch {
      return [];
    }
  }

  const resolved = path.isAbsolute(spec) ? spec : path.resolve(workspacePath, spec);
  try {
    const stats = statSync(resolved);
    if (stats.isDirectory()) {
      return walkForFiles(resolved).sort();
    }
    if (stats.isFile()) {
      return [resolved];
    }
  } catch {
    return [];
  }

  return [];
}

/**
 * Recursively detects Node/TS and .NET projects, filters noise source files, and discovers
 * coverage report artifacts in a local workspace or polyglot monorepo.
 */
export function detectWorkspace(
  workspacePathInput: string,
  options: DetectWorkspaceOptions = {},
): WorkspaceDetectionResult {
  const workspacePath = path.resolve(workspacePathInput);
  const warnings: string[] = [];
  const projects: DetectedProject[] = [];
  const sourceFiles: string[] = [];
  const excludedFiles: ExcludedSourceFile[] = [];
  const discoveredCoverageDirs = new Set<string>();
  const discoveredTestResultsDirs = new Set<string>();
  const ecosystemSet = new Set<Ecosystem>();

  const walk = (dir: string): void => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      warnings.push(
        `Could not read directory ${toRelativePosix(workspacePath, dir)}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    const sortedEntries = [...entries].sort((a, b) => a.name.localeCompare(b.name));
    const nodeManifests: string[] = [];
    const dotnetManifests: string[] = [];
    const dartManifests: string[] = [];

    for (const entry of sortedEntries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (entry.name === "coverage") {
          discoveredCoverageDirs.add(fullPath);
          continue;
        }
        if (entry.name === "TestResults") {
          discoveredTestResultsDirs.add(fullPath);
          continue;
        }
        if (!SKIPPED_DIRS.has(entry.name)) {
          walk(fullPath);
        }
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const name = entry.name;
      if (name === "package.json" || name === "tsconfig.json") {
        nodeManifests.push(name);
      } else if (name.endsWith(".sln") || name.endsWith(".csproj")) {
        dotnetManifests.push(name);
      } else if (name === "pubspec.yaml") {
        dartManifests.push(name);
      }

      const ext = path.extname(name).toLowerCase();
      let sourceEcosystem: Ecosystem | null = null;
      if (NODE_TS_SOURCE_EXTENSIONS.has(ext)) {
        sourceEcosystem = "node-ts";
      } else if (DOTNET_SOURCE_EXTENSIONS.has(ext)) {
        sourceEcosystem = "dotnet";
      } else if (DART_SOURCE_EXTENSIONS.has(ext)) {
        sourceEcosystem = "flutter-dart";
      }

      if (sourceEcosystem !== null) {
        const relPosix = toRelativePosix(workspacePath, fullPath);
        const content = safeReadTextPrefix(fullPath, MAX_HEURISTIC_READ_BYTES);
        const exclusion = evaluateExclusion(relPosix, sourceEcosystem, {
          content,
          extraExcludePatterns: options.extraExcludePatterns,
        });
        if (exclusion.excluded) {
          excludedFiles.push({
            path: relPosix,
            ecosystem: sourceEcosystem,
            reason: exclusion.reason ?? "Excluded as noise",
          });
        } else {
          sourceFiles.push(relPosix);
        }
      }
    }

    const relDir = toRelativePosix(workspacePath, dir);
    const dirFallbackName = path.basename(dir);

    if (nodeManifests.length > 0) {
      const pkgJsonPath = path.join(dir, "package.json");
      const name = nodeManifests.includes("package.json")
        ? safeReadPackageName(pkgJsonPath, dirFallbackName)
        : dirFallbackName;
      const isTestProject = relDir !== "." && hasTestDirectorySegment(relDir);
      projects.push({
        path: relDir,
        name,
        ecosystem: "node-ts",
        manifests: nodeManifests,
        ...(isTestProject ? { isTestProject: true } : {}),
      });
      ecosystemSet.add("node-ts");
    }

    if (dotnetManifests.length > 0) {
      const hasSln = dotnetManifests.some((m) => m.endsWith(".sln"));
      const csprojManifests = dotnetManifests.filter((m) => m.endsWith(".csproj"));
      let isTestProject = false;
      if (!hasSln && csprojManifests.length > 0) {
        isTestProject = csprojManifests.every((manifest) => {
          const xml = safeReadTextPrefix(path.join(dir, manifest), MAX_HEURISTIC_READ_BYTES);
          const relCsproj = relDir === "." ? manifest : path.posix.join(relDir, manifest);
          return isDotNetTestCsproj(manifest, xml) || isDotNetTestSupportCsproj(relCsproj, xml);
        });
      }

      const primaryManifest =
        dotnetManifests.find((m) => m.endsWith(".sln")) ?? dotnetManifests[0] ?? dirFallbackName;
      const name = path.basename(primaryManifest, path.extname(primaryManifest));
      projects.push({
        path: relDir,
        name,
        ecosystem: "dotnet",
        manifests: dotnetManifests,
        ...(isTestProject ? { isTestProject: true } : {}),
      });
      ecosystemSet.add("dotnet");
    }

    if (dartManifests.length > 0) {
      const meta = parsePubspecMetadata(path.join(dir, "pubspec.yaml"), dirFallbackName);
      const isTestProject = relDir !== "." && hasTestDirectorySegment(relDir);
      projects.push({
        path: relDir,
        name: meta.name,
        ecosystem: "flutter-dart",
        manifests: dartManifests,
        ...(isTestProject ? { isTestProject: true } : {}),
        ...(meta.isFlutter ? { isFlutter: true } : {}),
      });
      ecosystemSet.add("flutter-dart");
    }
  };

  walk(workspacePath);

  // Discover standard report artifacts inside every `coverage/` and `TestResults/` directory at any depth.
  const discoveredReportPaths = new Set<string>();
  for (const coverageDir of discoveredCoverageDirs) {
    for (const candidate of walkCoverageDir(coverageDir)) {
      discoveredReportPaths.add(path.resolve(candidate));
    }
  }
  for (const testResultsDir of discoveredTestResultsDirs) {
    for (const candidate of walkTestResultsDir(testResultsDir)) {
      discoveredReportPaths.add(path.resolve(candidate));
    }
  }

  // Only include explicit overrides (such as `golden-reports/*`) when passed by caller.
  if (options.reportPaths !== undefined) {
    for (const spec of options.reportPaths) {
      const expanded = expandExplicitReportPath(workspacePath, spec);
      if (expanded.length === 0) {
        warnings.push(`Configured report path did not match any files: ${spec}`);
        continue;
      }
      for (const candidate of expanded) {
        discoveredReportPaths.add(path.resolve(candidate));
      }
    }
  }

  const reports: DiscoveredReport[] = [];
  for (const reportPath of [...discoveredReportPaths].sort()) {
    const inspected = inspectReportFile(workspacePath, reportPath);
    if (inspected !== null) {
      reports.push(inspected);
      ecosystemSet.add(inspected.ecosystem);
    }
  }

  sourceFiles.sort();
  excludedFiles.sort((a, b) => a.path.localeCompare(b.path));
  projects.sort((a, b) => a.path.localeCompare(b.path) || a.ecosystem.localeCompare(b.ecosystem));

  const ecosystems = [...ecosystemSet].sort();

  return {
    workspacePath,
    ecosystems,
    projects,
    sourceFiles,
    excludedFiles,
    reports,
    warnings,
  };
}
