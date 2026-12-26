import type { BranchSpan, CoverageReportInfo, FileAnalysisRecord } from "@ata/shared";
import {
  buildMissedBranchSummary,
  calculateCoveragePct,
  computeBranchStats,
  computeFunctionStats,
  computeLineStats,
  type NodeTsCoverageFormat,
  type ParsedBranchHit,
  type ParsedCoverageReport,
  type ParsedCoverageSummary,
  type ParsedFileCoverage,
  type ParsedFunctionHit,
  toBranchSpan,
} from "./types.js";

/**
 * Resolution priority: higher number wins when multiple reports cover the same file.
 * `istanbul-json` is highest because it preserves exact `branchMap` column spans and kinds.
 */
export const FORMAT_PRIORITY: Record<NodeTsCoverageFormat, number> = {
  "istanbul-json": 3,
  lcov: 2,
  "cobertura-xml": 1,
};

/**
 * Tracks format precedence when multiple reports overlap on the same file.
 */
export interface PrecedenceOverride {
  path: string;
  selectedFormat: NodeTsCoverageFormat;
  ignoredFormats: NodeTsCoverageFormat[];
}

/**
 * Normalized per-file coverage output ready for `@ata/shared`'s `FileAnalysisRecord`.
 */
export interface ResolvedFileCoverage {
  path: string;
  ecosystem: "node-ts";
  sourceRebasedFrom?: string;
  coverageReportPath?: string;
  sourceFormat: NodeTsCoverageFormat;
  coveredLines: number[];
  uncoveredLines: number[];
  lineHits: Record<string, number>;
  totalLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  branches: BranchSpan[];
  parsedBranches: ParsedBranchHit[];
  functions: ParsedFunctionHit[];
  totalFunctions: number;
  coveredFunctions: number;
  functionCoveragePct: number;
  statements?: ParsedFileCoverage["statements"];
}

/**
 * Unified output from {@link resolveCoverageReports}.
 */
export interface ResolvedCoverageResult {
  files: ResolvedFileCoverage[];
  reports: CoverageReportInfo[];
  summary: ParsedCoverageSummary;
  unmatchedPaths: string[];
  precedenceOverrides: PrecedenceOverride[];
}

function mergeSamePriorityBranches(
  baseBranches: readonly ParsedBranchHit[],
  incomingBranches: readonly ParsedBranchHit[],
): ParsedBranchHit[] {
  const byKey = new Map<string, ParsedBranchHit>();

  const branchKey = (branch: ParsedBranchHit): string => {
    const col = branch.column ?? "";
    const idx = branch.branchIndex ?? "";
    return `${branch.line}:${col}:${idx}`;
  };

  for (const branch of baseBranches) {
    byKey.set(branchKey(branch), { ...branch, hits: [...branch.hits] });
  }

  for (const incoming of incomingBranches) {
    const key = branchKey(incoming);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, { ...incoming, hits: [...incoming.hits] });
      continue;
    }

    const maxArms = Math.max(existing.hits.length, incoming.hits.length);
    const mergedHits: number[] = [];
    for (let i = 0; i < maxArms; i += 1) {
      mergedHits.push(Math.max(existing.hits[i] ?? 0, incoming.hits[i] ?? 0));
    }

    const totalPaths = mergedHits.length;
    const coveredPaths = mergedHits.filter((count) => count > 0).length;
    const isPartial = coveredPaths > 0 && coveredPaths < totalPaths;
    const kind = existing.kind !== "other" ? existing.kind : incoming.kind;

    const merged: ParsedBranchHit = {
      ...existing,
      kind,
      hits: mergedHits,
      totalPaths,
      coveredPaths,
      isPartial,
      column: existing.column ?? incoming.column,
      endLine: existing.endLine ?? incoming.endLine,
      endColumn: existing.endColumn ?? incoming.endColumn,
      armLocations: existing.armLocations ?? incoming.armLocations,
      missedSummary: buildMissedBranchSummary(kind, mergedHits),
    };
    byKey.set(key, merged);
  }

  return [...byKey.values()].sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return (a.column ?? 0) - (b.column ?? 0);
  });
}

function mergeSamePriorityFiles(
  base: ParsedFileCoverage,
  incoming: ParsedFileCoverage,
): ParsedFileCoverage {
  const mergedLineHits: Record<number, number> = { ...base.lineHits };
  for (const [lineStr, hits] of Object.entries(incoming.lineHits)) {
    const lineNum = Number.parseInt(lineStr, 10);
    const existing = mergedLineHits[lineNum];
    if (existing === undefined || hits > existing) {
      mergedLineHits[lineNum] = hits;
    }
  }

  const fnByKey = new Map<string, ParsedFunctionHit>();
  for (const fn of base.functions) {
    fnByKey.set(`${fn.name}@${fn.line}`, { ...fn });
  }
  for (const fn of incoming.functions) {
    const key = `${fn.name}@${fn.line}`;
    const existing = fnByKey.get(key);
    if (existing === undefined) {
      fnByKey.set(key, { ...fn });
    } else {
      existing.hits = Math.max(existing.hits, fn.hits);
      existing.endLine = existing.endLine ?? fn.endLine;
      existing.column = existing.column ?? fn.column;
      existing.endColumn = existing.endColumn ?? fn.endColumn;
    }
  }

  const branches = mergeSamePriorityBranches(base.branches, incoming.branches);
  const functions = [...fnByKey.values()].sort((a, b) => a.line - b.line);

  const lineStats = computeLineStats(mergedLineHits);
  const branchStats = computeBranchStats(branches);
  const functionStats = computeFunctionStats(functions);

  return {
    ...base,
    lineHits: mergedLineHits,
    ...lineStats,
    branches,
    ...branchStats,
    functions,
    ...functionStats,
  };
}

function toStringKeyedLineHits(lineHits: Record<number, number>): Record<string, number> {
  const result: Record<string, number> = {};
  const keys = Object.keys(lineHits)
    .map((k) => Number.parseInt(k, 10))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  for (const line of keys) {
    result[String(line)] = lineHits[line] ?? 0;
  }
  return result;
}

interface CandidateEntry {
  file: ParsedFileCoverage;
  reportPath?: string;
}

/**
 * Merges multiple parsed Node/TS coverage reports into a single normalized per-file map.
 *
 * Precedence for overlapping files:
 * `istanbul-json` > `lcov` > `cobertura-xml` (preserving exact `branchMap` column spans).
 *
 * Non-overlapping files (e.g. from separate monorepo packages) are combined into one result.
 * Multiple reports of the **same** format covering the same file are merged by taking max hits.
 */
export function resolveCoverageReports(
  reports: readonly ParsedCoverageReport[],
): ResolvedCoverageResult {
  const candidatesByPath = new Map<string, CandidateEntry[]>();
  const unmatchedSet = new Set<string>();
  const reportInfos: CoverageReportInfo[] = [];

  for (const report of reports) {
    for (const unmatched of report.unmatchedPaths) {
      unmatchedSet.add(unmatched);
    }

    reportInfos.push({
      format: report.format,
      ecosystem: "node-ts",
      path: report.reportPath ?? `<in-memory:${report.format}>`,
      isStale: false,
      fileCount: report.files.length,
    });

    for (const file of report.files) {
      const list = candidatesByPath.get(file.path) ?? [];
      list.push({ file, reportPath: report.reportPath });
      candidatesByPath.set(file.path, list);
    }
  }

  const resolvedFiles: ResolvedFileCoverage[] = [];
  const precedenceOverrides: PrecedenceOverride[] = [];

  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;
  let totalFunctions = 0;
  let coveredFunctions = 0;

  const sortedPaths = [...candidatesByPath.keys()].sort((a, b) => a.localeCompare(b));

  for (const filePath of sortedPaths) {
    const candidates = candidatesByPath.get(filePath);
    if (candidates === undefined || candidates.length === 0) {
      continue;
    }

    // Determine winning format by priority.
    let bestPriority = -1;
    for (const candidate of candidates) {
      const priority = FORMAT_PRIORITY[candidate.file.format];
      if (priority > bestPriority) {
        bestPriority = priority;
      }
    }

    const winners = candidates.filter((c) => FORMAT_PRIORITY[c.file.format] === bestPriority);
    const losers = candidates.filter((c) => FORMAT_PRIORITY[c.file.format] < bestPriority);

    const firstWinner = winners[0];
    if (firstWinner === undefined) {
      continue;
    }

    let merged = firstWinner.file;
    for (let i = 1; i < winners.length; i += 1) {
      const next = winners[i];
      if (next !== undefined) {
        merged = mergeSamePriorityFiles(merged, next.file);
      }
    }

    if (losers.length > 0) {
      const ignoredFormats = [...new Set(losers.map((l) => l.file.format))];
      precedenceOverrides.push({
        path: filePath,
        selectedFormat: merged.format,
        ignoredFormats,
      });
    }

    const record: ResolvedFileCoverage = {
      path: merged.path,
      ecosystem: "node-ts",
      sourceFormat: merged.format,
      coveredLines: merged.coveredLines,
      uncoveredLines: merged.uncoveredLines,
      lineHits: toStringKeyedLineHits(merged.lineHits),
      totalLines: merged.totalLines,
      lineCoveragePct: merged.lineCoveragePct,
      totalBranches: merged.totalBranches,
      coveredBranches: merged.coveredBranches,
      branchCoveragePct: merged.branchCoveragePct,
      branches: merged.branches.map(toBranchSpan),
      parsedBranches: merged.branches,
      functions: merged.functions,
      totalFunctions: merged.totalFunctions,
      coveredFunctions: merged.coveredFunctions,
      functionCoveragePct: merged.functionCoveragePct,
    };

    if (merged.wasRebased) {
      record.sourceRebasedFrom = merged.rawPath;
    }
    if (firstWinner.reportPath !== undefined) {
      record.coverageReportPath = firstWinner.reportPath;
    }
    if (merged.statements !== undefined) {
      record.statements = merged.statements;
    }

    totalLines += record.totalLines;
    coveredLines += record.coveredLines.length;
    totalBranches += record.totalBranches;
    coveredBranches += record.coveredBranches;
    totalFunctions += record.totalFunctions;
    coveredFunctions += record.coveredFunctions;

    resolvedFiles.push(record);
  }

  return {
    files: resolvedFiles,
    reports: reportInfos,
    summary: {
      totalFiles: resolvedFiles.length,
      totalLines,
      coveredLines,
      lineCoveragePct: calculateCoveragePct(coveredLines, totalLines),
      totalBranches,
      coveredBranches,
      branchCoveragePct: calculateCoveragePct(coveredBranches, totalBranches),
      totalFunctions,
      coveredFunctions,
      functionCoveragePct: calculateCoveragePct(coveredFunctions, totalFunctions),
    },
    unmatchedPaths: [...unmatchedSet].sort((a, b) => a.localeCompare(b)),
    precedenceOverrides,
  };
}

/**
 * Extracts the coverage fields of a {@link ResolvedFileCoverage} in the exact shape
 * expected by `@ata/shared`'s {@link FileAnalysisRecord}.
 */
export function toFileAnalysisCoverageFields(
  resolved: ResolvedFileCoverage,
): Pick<
  FileAnalysisRecord,
  | "path"
  | "ecosystem"
  | "sourceRebasedFrom"
  | "coverageReportPath"
  | "coveredLines"
  | "uncoveredLines"
  | "lineHits"
  | "totalLines"
  | "lineCoveragePct"
  | "totalBranches"
  | "coveredBranches"
  | "branchCoveragePct"
  | "branches"
> {
  return {
    path: resolved.path,
    ecosystem: resolved.ecosystem,
    sourceRebasedFrom: resolved.sourceRebasedFrom,
    coverageReportPath: resolved.coverageReportPath,
    coveredLines: [...resolved.coveredLines],
    uncoveredLines: [...resolved.uncoveredLines],
    lineHits: { ...resolved.lineHits },
    totalLines: resolved.totalLines,
    lineCoveragePct: resolved.lineCoveragePct,
    totalBranches: resolved.totalBranches,
    coveredBranches: resolved.coveredBranches,
    branchCoveragePct: resolved.branchCoveragePct,
    branches: resolved.branches.map((branch) => ({ ...branch, hits: [...branch.hits] })),
  };
}
