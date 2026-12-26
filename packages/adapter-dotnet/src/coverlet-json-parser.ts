import { createPathRebaser, normalizeCoveragePath, type PathRebaser } from "@ata/core";
import {
  computeTruncatedPct,
  computeTruncatedRate,
  summarizeBranches,
  summarizeLineHits,
} from "./coverage-math.js";
import { foldDotNetMethodEntries, parseCoverletMethodKey } from "./state-machine-demangler.js";
import type {
  DotNetBranchPoint,
  DotNetCoverageReport,
  DotNetFileCoverage,
  DotNetParseOptions,
  RawDotNetMethodEntry,
} from "./types.js";

interface RawCoverletBranch {
  Line?: unknown;
  Offset?: unknown;
  EndOffset?: unknown;
  Path?: unknown;
  Ordinal?: unknown;
  Hits?: unknown;
}

interface RawCoverletMethod {
  Lines?: Record<string, unknown>;
  Branches?: RawCoverletBranch[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolvePathRebaser(options: DotNetParseOptions): PathRebaser | null {
  if (options.pathRebaser) {
    return options.pathRebaser;
  }
  if (options.workspaceFiles) {
    return createPathRebaser(options.workspaceFiles, options.explicitMappings);
  }
  return null;
}

function toOptionalInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

interface FileBucket {
  path: string;
  sourceRebasedFrom?: string;
  isRebased: boolean;
  entries: RawDotNetMethodEntry[];
}

/**
 * Parses a Coverlet JSON coverage report (`coverage.json`: module -> file -> class -> method ->
 * `{ Lines, Branches }`), rebasing paths via `@ata/core`'s `PathRebaser` and folding C# compiler
 * state-machine / closure entries back into their declaring parent methods.
 */
export function parseCoverletJson(
  input: string | Record<string, unknown>,
  options: DotNetParseOptions = {},
): DotNetCoverageReport {
  const parsed: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (!isPlainObject(parsed)) {
    throw new Error("Invalid Coverlet JSON: expected top-level object keyed by module name.");
  }

  const mergeStrategy = options.mergeStrategy ?? "sum";
  const rebaser = resolvePathRebaser(options);
  const fileBuckets = new Map<string, FileBucket>();
  const unmatchedSet = new Set<string>();

  for (const moduleValue of Object.values(parsed)) {
    if (!isPlainObject(moduleValue)) {
      continue;
    }

    for (const [rawFilePath, fileValue] of Object.entries(moduleValue)) {
      if (!isPlainObject(fileValue)) {
        continue;
      }

      const normalizedRaw = normalizeCoveragePath(rawFilePath);
      const rebased = rebaser ? rebaser.rebase(rawFilePath) : null;
      const isRebased = rebased !== null;
      const targetPath = rebased ?? normalizedRaw;

      if (rebaser && !isRebased) {
        unmatchedSet.add(normalizedRaw);
      }

      let bucket = fileBuckets.get(targetPath);
      if (!bucket) {
        bucket = {
          path: targetPath,
          ...(isRebased ? { sourceRebasedFrom: normalizedRaw } : {}),
          isRebased,
          entries: [],
        };
        fileBuckets.set(targetPath, bucket);
      }

      for (const [className, classValue] of Object.entries(fileValue)) {
        if (!isPlainObject(classValue)) {
          continue;
        }

        for (const [rawMethodKey, methodValue] of Object.entries(classValue)) {
          if (!isPlainObject(methodValue)) {
            continue;
          }

          const method = methodValue as RawCoverletMethod;
          const parsedKey = parseCoverletMethodKey(rawMethodKey);
          const effectiveClassName = parsedKey?.className ?? className;
          const effectiveMethodName = parsedKey?.methodName ?? rawMethodKey;
          const signature = parsedKey?.signature;

          const lineHits: Record<number, number> = {};
          if (isPlainObject(method.Lines)) {
            for (const [lineStr, hitsRaw] of Object.entries(method.Lines)) {
              const lineNumber = Number.parseInt(lineStr, 10);
              const hits = toOptionalInt(hitsRaw) ?? 0;
              if (Number.isInteger(lineNumber) && lineNumber > 0) {
                lineHits[lineNumber] = Math.max(0, hits);
              }
            }
          }

          const branchPoints: DotNetBranchPoint[] = [];
          if (Array.isArray(method.Branches)) {
            for (const rawBranch of method.Branches) {
              if (!isPlainObject(rawBranch)) {
                continue;
              }
              const line = toOptionalInt(rawBranch.Line);
              if (line === undefined || line <= 0) {
                continue;
              }
              const hits = Math.max(0, toOptionalInt(rawBranch.Hits) ?? 0);
              const offset = toOptionalInt(rawBranch.Offset);
              const endOffset = toOptionalInt(rawBranch.EndOffset);
              const path = toOptionalInt(rawBranch.Path);
              const ordinal = toOptionalInt(rawBranch.Ordinal);

              branchPoints.push({
                line,
                ...(offset !== undefined ? { offset } : {}),
                ...(endOffset !== undefined ? { endOffset } : {}),
                ...(path !== undefined ? { path } : {}),
                ...(ordinal !== undefined ? { ordinal } : {}),
                hits,
                coveredArms: hits > 0 ? 1 : 0,
                totalArms: 1,
              });
            }
          }

          bucket.entries.push({
            className: effectiveClassName,
            methodName: effectiveMethodName,
            ...(signature ? { signature } : {}),
            lineHits,
            branchPoints,
          });
        }
      }
    }
  }

  const files: DotNetFileCoverage[] = [];
  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;

  for (const bucket of fileBuckets.values()) {
    const folded = foldDotNetMethodEntries(bucket.entries, mergeStrategy);
    const lineSummary = summarizeLineHits(folded.lineHits);
    const branchSummary = summarizeBranches(folded.branches);

    totalLines += lineSummary.totalLines;
    coveredLines += lineSummary.coveredLines.length;
    totalBranches += branchSummary.totalBranches;
    coveredBranches += branchSummary.coveredBranches;

    files.push({
      path: bucket.path,
      ...(bucket.sourceRebasedFrom !== undefined
        ? { sourceRebasedFrom: bucket.sourceRebasedFrom }
        : {}),
      isRebased: bucket.isRebased,
      lineHits: lineSummary.sortedLineHits,
      coveredLines: lineSummary.coveredLines,
      uncoveredLines: lineSummary.uncoveredLines,
      totalLines: lineSummary.totalLines,
      lineRate: lineSummary.lineRate,
      lineCoveragePct: lineSummary.lineCoveragePct,
      branches: folded.branches,
      coveredBranches: branchSummary.coveredBranches,
      totalBranches: branchSummary.totalBranches,
      branchRate: branchSummary.branchRate,
      branchCoveragePct: branchSummary.branchCoveragePct,
      methods: folded.methods,
    });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: "coverlet-json",
    ecosystem: "dotnet",
    ...(options.reportPath ? { reportPath: options.reportPath } : {}),
    sources: [],
    files,
    unmatchedFiles: [...unmatchedSet].sort(),
    totalLines,
    coveredLines,
    lineRate: computeTruncatedRate(coveredLines, totalLines),
    lineCoveragePct: computeTruncatedPct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchRate: computeTruncatedRate(coveredBranches, totalBranches),
    branchCoveragePct: computeTruncatedPct(coveredBranches, totalBranches),
  };
}
