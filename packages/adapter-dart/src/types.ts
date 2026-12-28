import type { PathRebaser } from "@ata/core";
import type { BranchKind, BranchSpan, SymbolKind, SymbolVisibility } from "@ata/shared";

export interface DartLcovParseOptions {
  /** Optional path rebaser for container/CI prefix rebasing. */
  pathRebaser?: PathRebaser;
  /** Report file path attached to metadata. */
  reportPath?: string;
  /** Behavior when a report path does not match any workspace source file (default: `"skip"`). */
  unmatchedStrategy?: "skip" | "keep";
}

export interface ParsedDartBranchHit {
  id: string;
  line: number;
  kind: BranchKind;
  branchIndex: number;
  hits: number[];
  totalArms: number;
  coveredArms: number;
  isPartial: boolean;
  missedDescription?: string;
}

export interface ParsedDartFunctionHit {
  id: string;
  name: string;
  line: number;
  endLine?: number;
  hits: number;
}

export interface ParsedDartFileCoverage {
  path: string;
  rawPath: string;
  wasRebased: boolean;
  lineHits: Record<number, number>;
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineCoveragePct: number;
  branches: ParsedDartBranchHit[];
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  functions: ParsedDartFunctionHit[];
  hasBranchRecords: boolean;
  reportPath?: string;
}

export interface ParsedDartCoverageReport {
  format: "lcov";
  ecosystem: "flutter-dart";
  reportPath?: string;
  files: ParsedDartFileCoverage[];
  totalLines: number;
  coveredLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  hasBranchRecords: boolean;
  unmatchedPaths: string[];
  warnings: string[];
}

export interface DartAstSymbol {
  id: string;
  name: string;
  kind: SymbolKind;
  visibility: SymbolVisibility;
  isExported: boolean;
  parentName?: string;
  startLine: number;
  endLine: number;
  parameters: string[];
  cyclomaticComplexity: number;
}

export interface DartErrorPath {
  id: string;
  kind: "catch" | "throw" | "promise-catch" | "guard";
  startLine: number;
  endLine: number;
  bodyStartLine?: number;
  bodyEndLine?: number;
  exceptionType?: string;
  expression?: string;
  symbolId?: string;
  symbolName?: string;
}

export interface DartBranchLocation {
  id: string;
  line: number;
  kind: BranchKind;
  expression?: string;
}

export interface DartAstFileResult {
  filePath: string;
  symbols: DartAstSymbol[];
  errorPaths: DartErrorPath[];
  branches: DartBranchLocation[];
}

export interface DartSourceInput {
  filePath: string;
  sourceText: string;
}

export interface ReconciledDartErrorPath extends DartErrorPath {
  isCovered: boolean;
  coveredLines: number[];
  uncoveredLines: number[];
}

export interface ReconciledDartSymbol extends DartAstSymbol {
  coveredLines: number;
  uncoveredLines: number;
  totalLines: number;
  coveredLineNumbers: number[];
  uncoveredLineNumbers: number[];
  coveredBranches: number;
  uncoveredBranches: number;
  totalBranches: number;
  branches: BranchSpan[];
  partialBranches: BranchSpan[];
  uncoveredErrorPaths: ReconciledDartErrorPath[];
  isZeroCoveragePublic: boolean;
}

export interface ReconciledDartFile {
  filePath: string;
  symbols: ReconciledDartSymbol[];
  branches: BranchSpan[];
  partialBranches: BranchSpan[];
  uncoveredErrorPaths: ReconciledDartErrorPath[];
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  hasBranchRecords: boolean;
}

export function calculateDartCoveragePct(covered: number, total: number): number {
  if (total <= 0) {
    return 100;
  }
  return Math.round((covered / total) * 1000) / 10;
}
