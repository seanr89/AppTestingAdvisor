import type { BranchSpan } from "@ata/shared";
import type { DotNetBranchHit, DotNetBranchPoint, HitMergeStrategy } from "./types.js";

const FLOAT_EPSILON = 1e-9;

/**
 * Computes a coverage rate in `[0, 1]`, truncated to 4 decimal places to match Coverlet output.
 * Returns `1` when `total === 0` (matching Cobertura / Coverlet convention).
 */
export function computeTruncatedRate(covered: number, total: number): number {
  if (total <= 0) {
    return 1;
  }
  const clamped = Math.max(0, Math.min(covered, total));
  return Math.floor((clamped * 10000) / total + FLOAT_EPSILON) / 10000;
}

/**
 * Computes a coverage percentage in `[0, 100]`, truncated to 2 decimal places to match
 * Coverlet output (`23 / 34` -> `67.64`, `2 / 6` -> `33.33`, `57 / 95` -> `60`).
 */
export function computeTruncatedPct(covered: number, total: number): number {
  if (total <= 0) {
    return 100;
  }
  const clamped = Math.max(0, Math.min(covered, total));
  return Math.floor((clamped * 10000) / total + FLOAT_EPSILON) / 100;
}

/**
 * Combines two hit counts according to the chosen merge strategy.
 */
export function combineHits(
  existing: number,
  incoming: number,
  strategy: HitMergeStrategy,
): number {
  return strategy === "max" ? Math.max(existing, incoming) : existing + incoming;
}

/**
 * Merges numeric line-hit maps in place without dropping or duplicating line keys.
 */
export function mergeLineHits(
  target: Record<number, number>,
  source: Readonly<Record<number, number>>,
  strategy: HitMergeStrategy = "sum",
): Record<number, number> {
  for (const [lineKey, hits] of Object.entries(source)) {
    const line = Number(lineKey);
    if (!Number.isInteger(line) || line <= 0) {
      continue;
    }
    const normalizedHits = Math.max(0, hits);
    const existing = target[line];
    target[line] =
      existing === undefined ? normalizedHits : combineHits(existing, normalizedHits, strategy);
  }
  return target;
}

/**
 * Summarizes a `lineHits` map into sorted covered/uncovered line arrays and coverage totals.
 */
export function summarizeLineHits(lineHits: Readonly<Record<number, number>>): {
  sortedLineHits: Record<number, number>;
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineRate: number;
  lineCoveragePct: number;
} {
  const lineNumbers = Object.keys(lineHits)
    .map((key) => Number(key))
    .filter((line) => Number.isInteger(line) && line > 0)
    .sort((a, b) => a - b);

  const sortedLineHits: Record<number, number> = {};
  const coveredLines: number[] = [];
  const uncoveredLines: number[] = [];

  for (const line of lineNumbers) {
    const hits = Math.max(0, lineHits[line] ?? 0);
    sortedLineHits[line] = hits;
    if (hits > 0) {
      coveredLines.push(line);
    } else {
      uncoveredLines.push(line);
    }
  }

  const totalLines = lineNumbers.length;
  const coveredCount = coveredLines.length;
  return {
    sortedLineHits,
    coveredLines,
    uncoveredLines,
    totalLines,
    lineRate: computeTruncatedRate(coveredCount, totalLines),
    lineCoveragePct: computeTruncatedPct(coveredCount, totalLines),
  };
}

function mergeMissingBranches(a?: readonly number[], b?: readonly number[]): number[] | undefined {
  if (!a && !b) {
    return undefined;
  }
  const merged = new Set<number>();
  for (const item of a ?? []) {
    merged.add(item);
  }
  for (const item of b ?? []) {
    merged.add(item);
  }
  return merged.size > 0 ? [...merged].sort((x, y) => x - y) : undefined;
}

/**
 * Deduplicates and merges raw branch points sharing the same `(line, offset, path)`.
 *
 * When merging a Coverlet JSON detailed path point (`path !== undefined`, `totalArms === 1`)
 * with a Cobertura XML condition summary (`path === undefined`) at the same `(line, offset)`,
 * the detailed Coverlet path points are preserved so exact per-path hits are never lost or
 * double-counted.
 */
export function mergeBranchPoints(
  existing: readonly DotNetBranchPoint[],
  incoming: readonly DotNetBranchPoint[],
  strategy: HitMergeStrategy = "sum",
): DotNetBranchPoint[] {
  const byKey = new Map<string, DotNetBranchPoint>();
  const detailedOffsets = new Set<string>();
  let fallbackIndex = 0;

  const insert = (raw: DotNetBranchPoint): void => {
    const point: DotNetBranchPoint = {
      ...raw,
      hits: Math.max(0, raw.hits),
      coveredArms: Math.max(0, Math.min(raw.coveredArms, raw.totalArms)),
      totalArms: Math.max(1, raw.totalArms),
    };

    const hasOffset = point.offset !== undefined;
    const isDetailed = point.path !== undefined && point.totalArms === 1;
    const offsetGroupKey = hasOffset ? `${point.line}:O${point.offset}` : null;

    if (isDetailed && offsetGroupKey !== null) {
      detailedOffsets.add(offsetGroupKey);
      // Drop any Cobertura summary previously inserted for the same (line, offset).
      byKey.delete(`${offsetGroupKey}:SUMMARY`);
    } else if (!isDetailed && offsetGroupKey !== null && detailedOffsets.has(offsetGroupKey)) {
      // Exact Coverlet path points already exist for this (line, offset); skip coarse summary.
      return;
    }

    const key =
      hasOffset && point.path !== undefined
        ? `${point.line}:O${point.offset}:P${point.path}`
        : hasOffset
          ? `${point.line}:O${point.offset}:SUMMARY`
          : `${point.line}:IDX${fallbackIndex++}`;

    const prev = byKey.get(key);
    if (prev === undefined) {
      byKey.set(key, point);
      return;
    }

    const mergedTotal = Math.max(prev.totalArms, point.totalArms);
    const mergedHits = combineHits(prev.hits, point.hits, strategy);
    const mergedCovered = isDetailed
      ? mergedHits > 0
        ? 1
        : 0
      : Math.min(mergedTotal, Math.max(prev.coveredArms, point.coveredArms));

    const missingBranches = mergeMissingBranches(prev.missingBranches, point.missingBranches);
    byKey.set(key, {
      ...prev,
      endOffset: prev.endOffset ?? point.endOffset,
      ordinal: prev.ordinal ?? point.ordinal,
      hits: mergedHits,
      coveredArms: mergedCovered,
      totalArms: mergedTotal,
      ...(missingBranches ? { missingBranches } : {}),
    });
  };

  for (const pt of existing) {
    insert(pt);
  }
  for (const pt of incoming) {
    insert(pt);
  }

  return [...byKey.values()].sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    const offsetA = a.offset ?? Number.MAX_SAFE_INTEGER;
    const offsetB = b.offset ?? Number.MAX_SAFE_INTEGER;
    if (offsetA !== offsetB) {
      return offsetA - offsetB;
    }
    const pathA = a.path ?? Number.MAX_SAFE_INTEGER;
    const pathB = b.path ?? Number.MAX_SAFE_INTEGER;
    return pathA - pathB;
  });
}

/**
 * Groups deduplicated branch points by source line into normalized `DotNetBranchHit[]` records.
 */
export function buildBranchHitsFromPoints(points: readonly DotNetBranchPoint[]): DotNetBranchHit[] {
  if (points.length === 0) {
    return [];
  }

  const deduped = mergeBranchPoints([], points, "sum");
  const byLine = new Map<number, DotNetBranchPoint[]>();

  for (const point of deduped) {
    const group = byLine.get(point.line);
    if (group) {
      group.push(point);
    } else {
      byLine.set(point.line, [point]);
    }
  }

  const sortedLines = [...byLine.keys()].sort((a, b) => a - b);
  const result: DotNetBranchHit[] = [];

  for (const line of sortedLines) {
    const linePoints = byLine.get(line) ?? [];
    let coveredArms = 0;
    let totalArms = 0;
    const hits: number[] = [];
    let missingBranches: number[] | undefined;

    for (const point of linePoints) {
      coveredArms += point.coveredArms;
      totalArms += point.totalArms;
      if (point.path !== undefined && point.totalArms === 1) {
        hits.push(point.hits);
      } else {
        for (let i = 0; i < point.totalArms; i++) {
          hits.push(i < point.coveredArms ? Math.max(1, point.hits) : 0);
        }
      }
      if (point.missingBranches && point.missingBranches.length > 0) {
        missingBranches = mergeMissingBranches(missingBranches, point.missingBranches);
      }
    }

    const rate = computeTruncatedRate(coveredArms, totalArms);
    const conditionCoveragePct = computeTruncatedPct(coveredArms, totalArms);
    result.push({
      id: `line-${line}`,
      line,
      coveredArms,
      totalArms,
      hits,
      points: linePoints,
      rate,
      conditionCoveragePct,
      ...(missingBranches ? { missingBranches } : {}),
      isPartial: coveredArms > 0 && coveredArms < totalArms,
    });
  }

  return result;
}

/**
 * Sums branch totals across a list of line-level `DotNetBranchHit` records.
 */
export function summarizeBranches(branches: readonly DotNetBranchHit[]): {
  coveredBranches: number;
  totalBranches: number;
  branchRate: number;
  branchCoveragePct: number;
} {
  let coveredBranches = 0;
  let totalBranches = 0;

  for (const branch of branches) {
    coveredBranches += branch.coveredArms;
    totalBranches += branch.totalArms;
  }

  return {
    coveredBranches,
    totalBranches,
    branchRate: computeTruncatedRate(coveredBranches, totalBranches),
    branchCoveragePct: computeTruncatedPct(coveredBranches, totalBranches),
  };
}

/**
 * Converts normalized `.NET` branch hits into `@ata/shared` `BranchSpan` records.
 */
export function toBranchSpans(branches: readonly DotNetBranchHit[]): BranchSpan[] {
  return branches.map((branch) => {
    const missedCount = Math.max(0, branch.totalArms - branch.coveredArms);
    const missedDescription =
      missedCount === 0
        ? undefined
        : branch.missingBranches && branch.missingBranches.length > 0
          ? `${missedCount} of ${branch.totalArms} branch path(s) uncovered (missing: ${branch.missingBranches.join(", ")})`
          : `${missedCount} of ${branch.totalArms} branch path(s) uncovered (${branch.conditionCoveragePct}%)`;

    return {
      id: branch.id,
      line: branch.line,
      kind: "other",
      hits: branch.hits,
      coveredArms: branch.coveredArms,
      totalArms: branch.totalArms,
      ...(missedDescription ? { missedDescription } : {}),
      isPartial: branch.isPartial,
    };
  });
}
