import { statSync } from "node:fs";

/**
 * Function returning a file's modification time in milliseconds, or `null`/`undefined`
 * if the file does not exist or cannot be stat'd.
 */
export type MtimeProvider = (filePath: string) => number | null | undefined;

export interface StalenessOptions {
  /** Allowed clock skew in milliseconds before flagging stale (default: 0). */
  toleranceMs?: number;
  /** Optional injected mtime lookup for unit testing. */
  mtimeProvider?: MtimeProvider;
}

export type StalenessStatus = "fresh" | "stale" | "missing-report" | "missing-source";

export interface FileStalenessResult {
  filePath: string;
  reportPath: string | null;
  sourceMtimeMs: number | null;
  reportMtimeMs: number | null;
  isCoverageStale: boolean;
  status: StalenessStatus;
}

export interface WorkspaceStalenessInput {
  filePath: string;
  reportPath?: string | null;
}

export interface WorkspaceStalenessResult {
  isStale: boolean;
  staleFiles: string[];
  missingReportFiles: string[];
  results: FileStalenessResult[];
}

/**
 * Default filesystem-backed {@link MtimeProvider} using `statSync`.
 */
export function defaultMtimeProvider(filePath: string): number | null {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

/**
 * Pure comparison helper returning `true` when `sourceMtimeMs` is strictly newer than
 * `reportMtimeMs + toleranceMs`. Returns `false` if either timestamp is missing/non-finite.
 */
export function isCoverageTimestampStale(
  sourceMtimeMs: number | null | undefined,
  reportMtimeMs: number | null | undefined,
  toleranceMs = 0,
): boolean {
  if (
    typeof sourceMtimeMs !== "number" ||
    typeof reportMtimeMs !== "number" ||
    !Number.isFinite(sourceMtimeMs) ||
    !Number.isFinite(reportMtimeMs)
  ) {
    return false;
  }
  const tolerance = Math.max(0, toleranceMs);
  return sourceMtimeMs - reportMtimeMs > tolerance;
}

/**
 * Pure workspace-level helper checking whether any source file timestamp is newer
 * than the given coverage report timestamp.
 */
export function isReportStaleForSources(
  sourceMtimeMsList: readonly (number | null | undefined)[],
  reportMtimeMs: number | null | undefined,
  toleranceMs = 0,
): boolean {
  return sourceMtimeMsList.some((sourceMtimeMs) =>
    isCoverageTimestampStale(sourceMtimeMs, reportMtimeMs, toleranceMs),
  );
}

/**
 * Compares a single source file's mtime against its coverage report's mtime.
 */
export function checkFileStaleness(
  sourcePath: string,
  reportPath: string | null | undefined,
  options: StalenessOptions = {},
): FileStalenessResult {
  const mtimeProvider = options.mtimeProvider ?? defaultMtimeProvider;
  const toleranceMs = options.toleranceMs ?? 0;

  const sourceMtimeRaw = mtimeProvider(sourcePath);
  const sourceMtimeMs = typeof sourceMtimeRaw === "number" ? sourceMtimeRaw : null;

  const normalizedReportPath = reportPath ?? null;
  const reportMtimeRaw = normalizedReportPath ? mtimeProvider(normalizedReportPath) : null;
  const reportMtimeMs = typeof reportMtimeRaw === "number" ? reportMtimeRaw : null;

  if (normalizedReportPath === null || reportMtimeMs === null) {
    return {
      filePath: sourcePath,
      reportPath: normalizedReportPath,
      sourceMtimeMs,
      reportMtimeMs: null,
      isCoverageStale: false,
      status: "missing-report",
    };
  }

  if (sourceMtimeMs === null) {
    return {
      filePath: sourcePath,
      reportPath: normalizedReportPath,
      sourceMtimeMs: null,
      reportMtimeMs,
      isCoverageStale: false,
      status: "missing-source",
    };
  }

  const stale = isCoverageTimestampStale(sourceMtimeMs, reportMtimeMs, toleranceMs);
  return {
    filePath: sourcePath,
    reportPath: normalizedReportPath,
    sourceMtimeMs,
    reportMtimeMs,
    isCoverageStale: stale,
    status: stale ? "stale" : "fresh",
  };
}

/**
 * Checks staleness across all analyzed files in a workspace.
 */
export function checkWorkspaceStaleness(
  files: readonly WorkspaceStalenessInput[],
  options: StalenessOptions = {},
): WorkspaceStalenessResult {
  const mtimeProvider = options.mtimeProvider ?? defaultMtimeProvider;
  const reportMtimeCache = new Map<string, number | null>();

  const cachedProvider: MtimeProvider = (targetPath) => {
    if (reportMtimeCache.has(targetPath)) {
      return reportMtimeCache.get(targetPath) ?? null;
    }
    const raw = mtimeProvider(targetPath);
    const value = typeof raw === "number" ? raw : null;
    reportMtimeCache.set(targetPath, value);
    return value;
  };

  const results: FileStalenessResult[] = [];
  const staleFiles: string[] = [];
  const missingReportFiles: string[] = [];

  for (const file of files) {
    const result = checkFileStaleness(file.filePath, file.reportPath, {
      toleranceMs: options.toleranceMs,
      mtimeProvider: cachedProvider,
    });
    results.push(result);
    if (result.status === "stale") {
      staleFiles.push(file.filePath);
    } else if (result.status === "missing-report") {
      missingReportFiles.push(file.filePath);
    }
  }

  return {
    isStale: staleFiles.length > 0,
    staleFiles,
    missingReportFiles,
    results,
  };
}
