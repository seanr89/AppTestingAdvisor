import type { BranchSpan } from "@ata/shared";
import { extractDartAst } from "./ast-extractor.js";
import type {
  DartAstSymbol,
  DartBranchLocation,
  DartSourceInput,
  ParsedDartFileCoverage,
  ReconciledDartErrorPath,
  ReconciledDartFile,
  ReconciledDartSymbol,
} from "./types.js";

function toBranchSpanFromCoverage(
  covBranch: ParsedDartFileCoverage["branches"][number],
  astBranches: readonly DartBranchLocation[],
): BranchSpan {
  const matchedAst = astBranches.find((b) => b.line === covBranch.line);
  return {
    id: covBranch.id,
    line: covBranch.line,
    kind: matchedAst?.kind ?? covBranch.kind,
    ...(matchedAst?.expression ? { expression: matchedAst.expression } : {}),
    hits: [...covBranch.hits],
    branchIndex: covBranch.branchIndex,
    coveredArms: covBranch.coveredArms,
    totalArms: covBranch.totalArms,
    ...(covBranch.missedDescription ? { missedDescription: covBranch.missedDescription } : {}),
    isPartial: covBranch.isPartial,
  };
}

function reconcileSymbol(
  sym: DartAstSymbol,
  coverage: ParsedDartFileCoverage | undefined,
  fileBranches: readonly BranchSpan[],
  uncoveredErrorPaths: readonly ReconciledDartErrorPath[],
): ReconciledDartSymbol {
  const coveredLineNumbers: number[] = [];
  const uncoveredLineNumbers: number[] = [];

  if (coverage) {
    for (const line of coverage.coveredLines) {
      if (line >= sym.startLine && line <= sym.endLine) {
        coveredLineNumbers.push(line);
      }
    }
    for (const line of coverage.uncoveredLines) {
      if (line >= sym.startLine && line <= sym.endLine) {
        uncoveredLineNumbers.push(line);
      }
    }
  }

  const symBranches = fileBranches.filter((b) => b.line >= sym.startLine && b.line <= sym.endLine);
  const partialBranches = symBranches.filter((b) => b.isPartial);
  let totalBranches = 0;
  let coveredBranches = 0;
  for (const branch of symBranches) {
    totalBranches += branch.totalArms;
    coveredBranches += branch.coveredArms;
  }

  const symErrorPaths = uncoveredErrorPaths.filter(
    (err) =>
      err.symbolId === sym.id || (err.startLine >= sym.startLine && err.startLine <= sym.endLine),
  );

  const totalLines = coveredLineNumbers.length + uncoveredLineNumbers.length;
  const isZeroCoveragePublic =
    sym.isExported && sym.kind !== "class" && totalLines > 0 && coveredLineNumbers.length === 0;

  return {
    ...sym,
    coveredLines: coveredLineNumbers.length,
    uncoveredLines: uncoveredLineNumbers.length,
    totalLines,
    coveredLineNumbers,
    uncoveredLineNumbers,
    coveredBranches,
    uncoveredBranches: Math.max(0, totalBranches - coveredBranches),
    totalBranches,
    branches: symBranches,
    partialBranches,
    uncoveredErrorPaths: symErrorPaths,
    isZeroCoveragePublic,
  };
}

/**
 * Reconciles zero-SDK Dart AST extraction results with parsed LCOV coverage data.
 * When `BRDA:` branch records are absent, gracefully degrades to line coverage +
 * AST-informed error-path and guard checks.
 */
export function analyzeDartFiles(
  sourceInputs: readonly DartSourceInput[],
  coverageByPath: ReadonlyMap<string, ParsedDartFileCoverage>,
): ReconciledDartFile[] {
  const results: ReconciledDartFile[] = [];

  for (const input of sourceInputs) {
    const ast = extractDartAst(input.filePath, input.sourceText);
    const coverage = coverageByPath.get(input.filePath);

    const branches: BranchSpan[] = coverage
      ? coverage.branches.map((branch) => toBranchSpanFromCoverage(branch, ast.branches))
      : [];
    const partialBranches = branches.filter((branch) => branch.isPartial);

    const coveredSet = new Set(coverage?.coveredLines ?? []);
    const uncoveredSet = new Set(coverage?.uncoveredLines ?? []);

    const uncoveredErrorPaths: ReconciledDartErrorPath[] = [];
    for (const errPath of ast.errorPaths) {
      const coveredLines: number[] = [];
      const uncoveredLines: number[] = [];
      const scanStart = errPath.bodyStartLine ?? errPath.startLine;
      const scanEnd = errPath.bodyEndLine ?? errPath.endLine;
      for (let line = scanStart; line <= scanEnd; line += 1) {
        if (coveredSet.has(line)) {
          coveredLines.push(line);
        } else if (uncoveredSet.has(line)) {
          uncoveredLines.push(line);
        }
      }
      if (uncoveredLines.length > 0 && coveredLines.length === 0) {
        uncoveredErrorPaths.push({
          ...errPath,
          isCovered: false,
          coveredLines,
          uncoveredLines,
        });
      } else if (uncoveredLines.length > 0 && errPath.kind === "guard") {
        uncoveredErrorPaths.push({
          ...errPath,
          isCovered: false,
          coveredLines,
          uncoveredLines,
        });
      }
    }

    const symbols = ast.symbols.map((sym) =>
      reconcileSymbol(sym, coverage, branches, uncoveredErrorPaths),
    );

    results.push({
      filePath: input.filePath,
      symbols,
      branches,
      partialBranches,
      uncoveredErrorPaths,
      coveredLines: coverage?.coveredLines ?? [],
      uncoveredLines: coverage?.uncoveredLines ?? [],
      totalLines: coverage?.totalLines ?? 0,
      lineCoveragePct: coverage?.lineCoveragePct ?? 0,
      totalBranches: coverage?.totalBranches ?? 0,
      coveredBranches: coverage?.coveredBranches ?? 0,
      branchCoveragePct: coverage?.branchCoveragePct ?? 0,
      hasBranchRecords: coverage?.hasBranchRecords ?? false,
    });
  }

  return results;
}
