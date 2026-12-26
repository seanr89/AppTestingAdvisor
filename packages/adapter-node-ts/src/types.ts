import type { BranchKind, BranchSpan } from "@ata/shared";

/**
 * Coverage report formats supported by `@ata/adapter-node-ts`.
 */
export type NodeTsCoverageFormat = "istanbul-json" | "lcov" | "cobertura-xml";

/**
 * Branch kind preserved by Node/TS coverage parsers.
 * Maps cleanly onto `@ata/shared`'s `BranchKind` via {@link toSharedBranchKind}.
 */
export type ParsedBranchKind = BranchKind | "logical" | "default-arg";

/**
 * Start/end source position for a parsed statement, function, or branch span.
 */
export interface ParsedLocationSpan {
  startLine: number;
  startColumn?: number;
  endLine?: number;
  endColumn?: number;
}

/**
 * Normalized branch hit record produced by Node/TS coverage parsers.
 * Directly compatible with `@ata/shared`'s `BranchSpan` via {@link toBranchSpan}.
 */
export interface ParsedBranchHit {
  id: string;
  line: number;
  endLine?: number;
  column?: number;
  endColumn?: number;
  kind: ParsedBranchKind;
  /** Original format-specific branch type (e.g. `cond-expr`, `binary-expr`, `lcov-brda`). */
  rawType?: string;
  /** Numeric branch or LCOV block index when reported. */
  branchIndex?: number;
  /** Per-arm hit counts. */
  hits: number[];
  /** Per-arm source locations when provided (e.g. Istanbul `branchMap[id].locations`). */
  armLocations?: Array<ParsedLocationSpan | null>;
  totalPaths: number;
  coveredPaths: number;
  isPartial: boolean;
  missedSummary?: string;
}

/**
 * Parsed function/method hit record.
 */
export interface ParsedFunctionHit {
  id: string;
  name: string;
  line: number;
  endLine?: number;
  column?: number;
  endColumn?: number;
  hits: number;
}

/**
 * Parsed statement hit record (preserved from Istanbul `statementMap` + `s`).
 */
export interface ParsedStatementHit {
  id: string;
  line: number;
  endLine?: number;
  column?: number;
  endColumn?: number;
  hits: number;
}

/**
 * Normalized coverage record for a single source file.
 */
export interface ParsedFileCoverage {
  /** Workspace-relative POSIX path (when rebased) or normalized report path. */
  path: string;
  /** Original raw path from the coverage report before rebasing. */
  rawPath: string;
  /** Whether {@link path} was rebased via a `PathRebaser`. */
  wasRebased: boolean;
  /** Format that produced this record. */
  format: NodeTsCoverageFormat;
  /** Line number (1-indexed) -> hit count. */
  lineHits: Record<number, number>;
  /** Sorted 1-indexed lines with hit count > 0. */
  coveredLines: number[];
  /** Sorted 1-indexed lines with hit count === 0. */
  uncoveredLines: number[];
  totalLines: number;
  coveredLineCount: number;
  lineCoveragePct: number;
  branches: ParsedBranchHit[];
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  functions: ParsedFunctionHit[];
  totalFunctions: number;
  coveredFunctions: number;
  functionCoveragePct: number;
  statements?: ParsedStatementHit[];
  totalStatements?: number;
  coveredStatements?: number;
  statementCoveragePct?: number;
}

/**
 * Summary totals across all files in a parsed coverage report.
 */
export interface ParsedCoverageSummary {
  totalFiles: number;
  totalLines: number;
  coveredLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  totalFunctions: number;
  coveredFunctions: number;
  functionCoveragePct: number;
}

/**
 * Normalized coverage report returned by every parser in `@ata/adapter-node-ts`.
 */
export interface ParsedCoverageReport {
  format: NodeTsCoverageFormat;
  ecosystem: "node-ts";
  reportPath?: string;
  files: ParsedFileCoverage[];
  summary: ParsedCoverageSummary;
  /** Raw paths that failed rebasing against the provided `PathRebaser`. */
  unmatchedPaths: string[];
  warnings: string[];
}

/**
 * Shared options accepted by Istanbul, LCOV, and Cobertura parsers.
 */
export interface CoverageParseOptions {
  /** Optional `PathRebaser` instance from `@ata/core` for rebasing foreign report paths. */
  pathRebaser?: {
    rebase(rawPath: string): string | null;
    rebaseCobertura?(filename: string, sources?: readonly string[]): string | null;
  };
  /** Optional report file path recorded on the returned report metadata. */
  reportPath?: string;
  /**
   * When `pathRebaser` is provided and returns `null` for a file entry:
   * - `"skip"` (default): omit from `files` and record in `unmatchedPaths`.
   * - `"keep-normalized"`: keep with normalized raw path and still record in `unmatchedPaths`.
   */
  unmatchedStrategy?: "skip" | "keep-normalized";
}

/**
 * Computes a coverage percentage truncated to 2 decimal places (matching Istanbul/Vitest).
 * Returns `100` when `total <= 0`.
 */
export function calculateCoveragePct(covered: number, total: number): number {
  if (total <= 0) {
    return 100;
  }
  return Math.floor((covered / total) * 10000 + 1e-9) / 100;
}

/**
 * Converts a {@link ParsedBranchKind} into a schema-valid `@ata/shared` {@link BranchKind}.
 */
export function toSharedBranchKind(kind: ParsedBranchKind): BranchKind {
  switch (kind) {
    case "logical":
    case "default-arg":
      return "other";
    default:
      return kind;
  }
}

/**
 * Converts a {@link ParsedBranchHit} into an `@ata/shared` {@link BranchSpan}.
 */
export function toBranchSpan(branch: ParsedBranchHit): BranchSpan {
  const span: BranchSpan = {
    id: branch.id,
    line: branch.line,
    kind: toSharedBranchKind(branch.kind),
    hits: [...branch.hits],
    coveredArms: branch.coveredPaths,
    totalArms: Math.max(1, branch.totalPaths),
    isPartial: branch.isPartial,
  };

  if (branch.column !== undefined) {
    span.column = branch.column;
  }
  if (branch.endLine !== undefined) {
    span.endLine = branch.endLine;
  }
  if (branch.endColumn !== undefined) {
    span.endColumn = branch.endColumn;
  }
  if (branch.branchIndex !== undefined) {
    span.branchIndex = branch.branchIndex;
  }
  if (branch.missedSummary !== undefined) {
    span.missedDescription = branch.missedSummary;
  }

  return span;
}

/**
 * Builds a concise human-readable summary of missed branch arms.
 * Returns `undefined` when every arm is covered.
 */
export function buildMissedBranchSummary(
  kind: ParsedBranchKind,
  hits: readonly number[],
): string | undefined {
  const total = hits.length;
  if (total === 0) {
    return undefined;
  }

  const missedIndices: number[] = [];
  for (let i = 0; i < total; i += 1) {
    if ((hits[i] ?? 0) === 0) {
      missedIndices.push(i);
    }
  }

  if (missedIndices.length === 0) {
    return undefined;
  }

  const covered = total - missedIndices.length;

  if (covered === 0) {
    switch (kind) {
      case "if":
        return "Neither branch taken (if/else uncovered)";
      case "ternary":
        return "Neither ternary arm taken";
      case "logical":
      case "logical-and":
      case "logical-or":
      case "nullish-coalescing":
      case "optional-chaining":
        return "Logical branch expression never evaluated";
      case "default-arg":
        return "Default argument branch never executed";
      case "switch":
        return `None of ${total} switch cases executed`;
      default:
        return `All ${total} paths uncovered`;
    }
  }

  if (total === 2 && missedIndices.length === 1) {
    const missed = missedIndices[0];
    switch (kind) {
      case "if":
        return missed === 0 ? "True (if) branch missed" : "False (else) branch missed";
      case "ternary":
        return missed === 0 ? "True (?) arm missed" : "False (:) arm missed";
      case "default-arg":
        return missed === 0 ? "Explicit argument path missed" : "Default fallback path missed";
      case "logical":
      case "logical-and":
      case "logical-or":
      case "nullish-coalescing":
        return missed === 0 ? "Left-hand path missed" : "Right-hand fallback path missed";
      default:
        break;
    }
  }

  const labels = missedIndices.map((idx) => idx + 1).join(", ");
  if (kind === "switch") {
    return `Switch case(s) ${labels} missed (${covered}/${total})`;
  }
  return `Branch arm(s) ${labels} missed (${covered}/${total})`;
}

/**
 * Computes summary totals across normalized file coverage entries.
 */
export function summarizeParsedFiles(files: readonly ParsedFileCoverage[]): ParsedCoverageSummary {
  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;
  let totalFunctions = 0;
  let coveredFunctions = 0;

  for (const file of files) {
    totalLines += file.totalLines;
    coveredLines += file.coveredLineCount;
    totalBranches += file.totalBranches;
    coveredBranches += file.coveredBranches;
    totalFunctions += file.totalFunctions;
    coveredFunctions += file.coveredFunctions;
  }

  return {
    totalFiles: files.length,
    totalLines,
    coveredLines,
    lineCoveragePct: calculateCoveragePct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchCoveragePct: calculateCoveragePct(coveredBranches, totalBranches),
    totalFunctions,
    coveredFunctions,
    functionCoveragePct: calculateCoveragePct(coveredFunctions, totalFunctions),
  };
}

/**
 * Helper to split a `lineHits` map into sorted covered/uncovered line arrays and totals.
 */
export function computeLineStats(lineHits: Record<number, number>): {
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  coveredLineCount: number;
  lineCoveragePct: number;
} {
  const coveredLines: number[] = [];
  const uncoveredLines: number[] = [];

  const sortedLines = Object.keys(lineHits)
    .map((key) => Number.parseInt(key, 10))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  for (const line of sortedLines) {
    const hits = lineHits[line] ?? 0;
    if (hits > 0) {
      coveredLines.push(line);
    } else {
      uncoveredLines.push(line);
    }
  }

  const totalLines = coveredLines.length + uncoveredLines.length;
  const coveredLineCount = coveredLines.length;
  return {
    coveredLines,
    uncoveredLines,
    totalLines,
    coveredLineCount,
    lineCoveragePct: calculateCoveragePct(coveredLineCount, totalLines),
  };
}

/**
 * Helper to compute branch totals across parsed branch hits.
 */
export function computeBranchStats(branches: readonly ParsedBranchHit[]): {
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
} {
  let totalBranches = 0;
  let coveredBranches = 0;

  for (const branch of branches) {
    totalBranches += branch.totalPaths;
    coveredBranches += branch.coveredPaths;
  }

  return {
    totalBranches,
    coveredBranches,
    branchCoveragePct: calculateCoveragePct(coveredBranches, totalBranches),
  };
}

/**
 * Helper to compute function totals across parsed function hits.
 */
export function computeFunctionStats(functions: readonly ParsedFunctionHit[]): {
  totalFunctions: number;
  coveredFunctions: number;
  functionCoveragePct: number;
} {
  const totalFunctions = functions.length;
  let coveredFunctions = 0;

  for (const fn of functions) {
    if (fn.hits > 0) {
      coveredFunctions += 1;
    }
  }

  return {
    totalFunctions,
    coveredFunctions,
    functionCoveragePct: calculateCoveragePct(coveredFunctions, totalFunctions),
  };
}
