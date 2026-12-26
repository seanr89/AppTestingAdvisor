import { type BranchSpan, computeSymbolRisk, type SymbolRecord } from "@ata/shared";
import {
  type AstBranchNode,
  type AstErrorPath,
  type AstFileResult,
  type AstSymbolInfo,
  extractTypeScriptAst,
} from "./ast-extractor.js";
import {
  calculateCoveragePct,
  type ParsedBranchHit,
  type ParsedFileCoverage,
  toBranchSpan,
} from "./types.js";

/**
 * Reconciled error/guard construct with coverage execution status.
 */
export interface ReconciledErrorPath extends AstErrorPath {
  isCovered: boolean;
  coveredLines: number[];
  uncoveredLines: number[];
}

/**
 * Reconciled symbol combining AST metadata with line, branch, and error-path coverage.
 */
export interface ReconciledSymbol extends AstSymbolInfo {
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineCoveragePct: number;
  branches: BranchSpan[];
  partialBranches: BranchSpan[];
  totalBranches: number;
  coveredBranches: number;
  uncoveredBranches: number;
  branchCoveragePct: number;
  errorPaths: ReconciledErrorPath[];
  uncoveredErrorPaths: ReconciledErrorPath[];
  isZeroCoveragePublic: boolean;
}

/**
 * Reconciled file combining AST extraction and coverage data.
 */
export interface ReconciledFileCoverage {
  filePath: string;
  language: "typescript" | "javascript";
  hasCoverageData: boolean;
  symbols: ReconciledSymbol[];
  branches: BranchSpan[];
  partialBranches: BranchSpan[];
  errorPaths: ReconciledErrorPath[];
  uncoveredErrorPaths: ReconciledErrorPath[];
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
}

/**
 * Input item for batch analysis via {@link analyzeTypeScriptFiles}.
 */
export interface TypeScriptSourceInput {
  filePath: string;
  sourceText: string;
}

function buildHumanMissedSummary(
  astNode: AstBranchNode | null,
  covBranch: ParsedBranchHit,
): string | undefined {
  const hits = covBranch.hits;
  const total = hits.length;
  if (total === 0) {
    return undefined;
  }

  const missed: number[] = [];
  for (let i = 0; i < total; i += 1) {
    if ((hits[i] ?? 0) === 0) {
      missed.push(i);
    }
  }
  if (missed.length === 0) {
    return undefined;
  }

  const covered = total - missed.length;
  const line = astNode?.line ?? covBranch.line;

  if (astNode !== null) {
    if (astNode.operator === "??") {
      if (covered === 0) {
        return `Nullish-coalescing '??' on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 1) {
        return `Fallback right-hand side of '??' on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 0) {
        return `Primary left-hand side of '??' on line ${line} never executed`;
      }
    }

    if (astNode.operator === "?.") {
      if (covered === 0) {
        return `Optional-chaining '?.' on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 1) {
        return `Short-circuit null/undefined path of '?.' on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 0) {
        return `Non-null path of '?.' on line ${line} never executed`;
      }
    }

    if (astNode.kind === "ternary") {
      if (covered === 0) {
        return `True/False branches of ternary on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 0) {
        return `True branch of ternary on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 1) {
        return `False branch of ternary on line ${line} never executed`;
      }
    }

    if (astNode.kind === "logical" && (astNode.operator === "&&" || astNode.operator === "||")) {
      if (covered === 0) {
        return `Logical '${astNode.operator}' branch on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 1) {
        return `Right-hand side of '${astNode.operator}' on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 0) {
        return `Left-hand side of '${astNode.operator}' on line ${line} never executed`;
      }
    }

    if (astNode.kind === "guard") {
      if (covered === 0) {
        return `Guard clause on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 0) {
        return `Early-exit guard path on line ${line} never triggered`;
      }
      if (total === 2 && missed[0] === 1) {
        return `Pass-through path after guard on line ${line} never executed`;
      }
    }

    if (astNode.kind === "if") {
      if (covered === 0) {
        return `Neither branch of 'if' on line ${line} executed`;
      }
      if (total === 2 && missed[0] === 0) {
        return `True (if) branch on line ${line} never executed`;
      }
      if (total === 2 && missed[0] === 1) {
        return `False (else) branch on line ${line} never executed`;
      }
    }

    if (astNode.kind === "switch") {
      if (covered === 0) {
        return `None of ${total} switch cases on line ${line} executed`;
      }
      const labels = missed.map((idx) => idx + 1).join(", ");
      return `Switch case(s) ${labels} on line ${line} never executed (${covered}/${total})`;
    }
  }

  return covBranch.missedSummary;
}

function kindsCompatible(astNode: AstBranchNode, covBranch: ParsedBranchHit): boolean {
  if (covBranch.kind === "other") {
    return true;
  }
  if (covBranch.kind === "if") {
    return astNode.kind === "if" || astNode.kind === "guard";
  }
  if (covBranch.kind === "ternary") {
    return astNode.kind === "ternary";
  }
  if (covBranch.kind === "logical") {
    return astNode.kind === "logical" || astNode.kind === "nullish";
  }
  if (covBranch.kind === "switch") {
    return astNode.kind === "switch";
  }
  return astNode.sharedKind === covBranch.kind;
}

function matchCoverageBranchToAst(
  covBranch: ParsedBranchHit,
  astNodesByLine: ReadonlyMap<number, AstBranchNode[]>,
  usedAstIds: Set<string>,
): AstBranchNode | null {
  const candidates = astNodesByLine.get(covBranch.line);
  if (candidates === undefined || candidates.length === 0) {
    return null;
  }

  const available = candidates.filter((node) => !usedAstIds.has(node.id));
  if (available.length === 0) {
    return null;
  }

  // 1. Exact column match (Istanbul columns are 0-indexed, AST columns are 1-indexed).
  if (covBranch.column !== undefined) {
    const targetCol1 = covBranch.column + 1;
    let bestExact: AstBranchNode | null = null;
    let bestDelta = Number.POSITIVE_INFINITY;

    for (const candidate of available) {
      const delta = Math.abs(candidate.column - targetCol1);
      if (delta <= 2 && kindsCompatible(candidate, covBranch) && delta < bestDelta) {
        bestExact = candidate;
        bestDelta = delta;
      }
    }

    if (bestExact !== null) {
      usedAstIds.add(bestExact.id);
      return bestExact;
    }

    // Also allow tight column match even if Istanbul reports e.g. `if` covering a logical expr.
    for (const candidate of available) {
      const delta = Math.abs(candidate.column - targetCol1);
      if (delta === 0) {
        usedAstIds.add(candidate.id);
        return candidate;
      }
    }
  }

  // 2. Fallback for LCOV/Cobertura (line-level): pick first compatible unused node on this line.
  const compatible = available.find((node) => kindsCompatible(node, covBranch));
  if (compatible !== undefined) {
    usedAstIds.add(compatible.id);
    return compatible;
  }

  // 3. Final fallback: first remaining AST branch node on this line.
  const fallback = available[0];
  if (fallback !== undefined) {
    usedAstIds.add(fallback.id);
    return fallback;
  }

  return null;
}

function reconcileBranches(ast: AstFileResult, coverage: ParsedFileCoverage | null): BranchSpan[] {
  if (coverage === null || coverage.branches.length === 0) {
    return [];
  }

  const astNodesByLine = new Map<number, AstBranchNode[]>();
  for (const node of ast.branches) {
    const list = astNodesByLine.get(node.line) ?? [];
    list.push(node);
    astNodesByLine.set(node.line, list);
  }

  const usedAstIds = new Set<string>();
  const reconciled: BranchSpan[] = [];

  for (const covBranch of coverage.branches) {
    const matchedAst = matchCoverageBranchToAst(covBranch, astNodesByLine, usedAstIds);
    const baseSpan = toBranchSpan(covBranch);

    if (matchedAst !== null) {
      baseSpan.kind = matchedAst.sharedKind;
      baseSpan.expression = matchedAst.expression;
      baseSpan.column = covBranch.column ?? Math.max(0, matchedAst.column - 1);
      baseSpan.endLine = covBranch.endLine ?? matchedAst.endLine;
      if (baseSpan.endColumn === undefined) {
        baseSpan.endColumn = Math.max(0, matchedAst.endColumn - 1);
      }
    }

    const summary = buildHumanMissedSummary(matchedAst, covBranch);
    if (summary !== undefined) {
      baseSpan.missedDescription = summary;
    }

    reconciled.push(baseSpan);
  }

  reconciled.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  return reconciled;
}

function reconcileErrorPaths(
  errorPaths: readonly AstErrorPath[],
  coverage: ParsedFileCoverage | null,
): ReconciledErrorPath[] {
  if (coverage === null) {
    return errorPaths.map((err) => ({
      ...err,
      isCovered: false,
      coveredLines: [],
      uncoveredLines: [],
    }));
  }

  const trackedLines = Object.keys(coverage.lineHits)
    .map((key) => Number.parseInt(key, 10))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  return errorPaths.map((err) => {
    const checkStart = err.bodyStartLine ?? err.startLine;
    const checkEnd = err.bodyEndLine ?? err.endLine;

    const coveredLines: number[] = [];
    const uncoveredLines: number[] = [];

    for (const line of trackedLines) {
      if (line >= checkStart && line <= checkEnd) {
        if ((coverage.lineHits[line] ?? 0) > 0) {
          coveredLines.push(line);
        } else {
          uncoveredLines.push(line);
        }
      }
    }

    // For `.catch(handler)`, check whether coverage reports an unexecuted callback at the call line.
    if (err.kind === "promise-catch") {
      const callbackFn = coverage.functions.find(
        (fn) => fn.line >= err.startLine && fn.line <= err.endLine && fn.hits === 0,
      );
      if (callbackFn !== undefined && uncoveredLines.length > 0) {
        return {
          ...err,
          isCovered: false,
          coveredLines,
          uncoveredLines,
        };
      }
      if (callbackFn !== undefined && coveredLines.length === 0) {
        return {
          ...err,
          isCovered: false,
          coveredLines,
          uncoveredLines,
        };
      }
    }

    const isCovered =
      coveredLines.length > 0 && uncoveredLines.length === 0
        ? true
        : uncoveredLines.length > 0 && coveredLines.length === 0
          ? false
          : coveredLines.length > 0;

    return {
      ...err,
      isCovered,
      coveredLines,
      uncoveredLines,
    };
  });
}

/**
 * Reconciles a parsed AST result against an optional {@link ParsedFileCoverage} record.
 */
export function reconcileFileCoverage(
  ast: AstFileResult,
  coverage: ParsedFileCoverage | null,
): ReconciledFileCoverage {
  const branches = reconcileBranches(ast, coverage);
  const partialBranches = branches.filter((b) => b.isPartial);
  const errorPaths = reconcileErrorPaths(ast.errorPaths, coverage);
  const uncoveredErrorPaths = errorPaths.filter((e) => !e.isCovered);

  const trackedLines =
    coverage !== null
      ? Object.keys(coverage.lineHits)
          .map((key) => Number.parseInt(key, 10))
          .filter((n) => Number.isFinite(n) && n > 0)
          .sort((a, b) => a - b)
      : [];

  const symbols: ReconciledSymbol[] = ast.symbols.map((sym) => {
    const symCoveredLines: number[] = [];
    const symUncoveredLines: number[] = [];

    if (coverage !== null) {
      for (const line of trackedLines) {
        if (line >= sym.startLine && line <= sym.endLine) {
          if ((coverage.lineHits[line] ?? 0) > 0) {
            symCoveredLines.push(line);
          } else {
            symUncoveredLines.push(line);
          }
        }
      }
    }

    const symBranches = branches.filter(
      (branch) => branch.line >= sym.startLine && branch.line <= sym.endLine,
    );
    const symPartialBranches = symBranches.filter((branch) => branch.isPartial);

    let symTotalBranches = 0;
    let symCoveredBranches = 0;
    for (const branch of symBranches) {
      symTotalBranches += branch.totalArms;
      symCoveredBranches += branch.coveredArms;
    }

    const symErrorPaths = errorPaths.filter(
      (err) =>
        err.symbolId === sym.id || (err.startLine >= sym.startLine && err.endLine <= sym.endLine),
    );
    const symUncoveredErrorPaths = symErrorPaths.filter((err) => !err.isCovered);

    const totalLines = symCoveredLines.length + symUncoveredLines.length;
    const isZeroCoveragePublic =
      sym.visibility === "public" &&
      sym.kind !== "class" &&
      symCoveredLines.length === 0 &&
      (totalLines > 0 || coverage === null);

    return {
      ...sym,
      coveredLines: symCoveredLines,
      uncoveredLines: symUncoveredLines,
      totalLines,
      lineCoveragePct: calculateCoveragePct(symCoveredLines.length, totalLines),
      branches: symBranches,
      partialBranches: symPartialBranches,
      totalBranches: symTotalBranches,
      coveredBranches: symCoveredBranches,
      uncoveredBranches: symTotalBranches - symCoveredBranches,
      branchCoveragePct: calculateCoveragePct(symCoveredBranches, symTotalBranches),
      errorPaths: symErrorPaths,
      uncoveredErrorPaths: symUncoveredErrorPaths,
      isZeroCoveragePublic,
    };
  });

  const fileCoveredLines = coverage?.coveredLines ?? [];
  const fileUncoveredLines = coverage?.uncoveredLines ?? [];
  const fileTotalLines = coverage?.totalLines ?? 0;

  let fileTotalBranches = 0;
  let fileCoveredBranches = 0;
  for (const branch of branches) {
    fileTotalBranches += branch.totalArms;
    fileCoveredBranches += branch.coveredArms;
  }

  return {
    filePath: ast.filePath,
    language: ast.language,
    hasCoverageData: coverage !== null,
    symbols,
    branches,
    partialBranches,
    errorPaths,
    uncoveredErrorPaths,
    coveredLines: [...fileCoveredLines],
    uncoveredLines: [...fileUncoveredLines],
    totalLines: fileTotalLines,
    lineCoveragePct: coverage?.lineCoveragePct ?? 0,
    totalBranches: fileTotalBranches,
    coveredBranches: fileCoveredBranches,
    branchCoveragePct: calculateCoveragePct(fileCoveredBranches, fileTotalBranches),
  };
}

/**
 * Convenience helper to extract AST and reconcile coverage for one TypeScript/JavaScript file.
 */
export function analyzeTypeScriptFile(
  filePath: string,
  sourceText: string,
  coverage: ParsedFileCoverage | null = null,
): ReconciledFileCoverage {
  const ast = extractTypeScriptAst(filePath, sourceText);
  return reconcileFileCoverage(ast, coverage);
}

/**
 * Fast batch helper to extract AST and reconcile coverage across many TypeScript/JavaScript files.
 */
export function analyzeTypeScriptFiles(
  files: readonly TypeScriptSourceInput[],
  coverageByPath?: ReadonlyMap<string, ParsedFileCoverage> | Record<string, ParsedFileCoverage>,
): ReconciledFileCoverage[] {
  const lookup = (filePath: string): ParsedFileCoverage | null => {
    if (coverageByPath === undefined) {
      return null;
    }
    if (coverageByPath instanceof Map) {
      return coverageByPath.get(filePath) ?? null;
    }
    return (coverageByPath as Record<string, ParsedFileCoverage | undefined>)[filePath] ?? null;
  };

  const results: ReconciledFileCoverage[] = [];
  for (const file of files) {
    results.push(analyzeTypeScriptFile(file.filePath, file.sourceText, lookup(file.filePath)));
  }
  return results;
}

/**
 * Converts a {@link ReconciledSymbol} into a schema-valid `@ata/shared` {@link SymbolRecord}.
 */
export function toSymbolRecord(
  symbol: ReconciledSymbol,
  options: { commits90d?: number; inCurrentDiff?: boolean; survivingMutants?: number } = {},
): SymbolRecord {
  const commits90d = options.commits90d ?? 0;
  const inCurrentDiff = options.inCurrentDiff ?? false;
  const survivingMutants = options.survivingMutants ?? 0;

  const { riskScore, riskBreakdown } = computeSymbolRisk({
    uncoveredLines: symbol.uncoveredLines.length,
    uncoveredBranches: symbol.uncoveredBranches,
    survivingMutants,
    isZeroCoveragePublic: symbol.isZeroCoveragePublic,
    cyclomaticComplexity: symbol.cyclomaticComplexity,
    commits90d,
    inCurrentDiff,
    visibility: symbol.visibility,
  });

  const record: SymbolRecord = {
    id: symbol.id,
    name: symbol.name,
    kind: symbol.kind,
    visibility: symbol.visibility,
    isExported: symbol.isExported,
    isEndpoint: symbol.isEndpoint,
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    parameters: [...symbol.parameters],
    cyclomaticComplexity: symbol.cyclomaticComplexity,
    coveredLines: symbol.coveredLines.length,
    uncoveredLines: symbol.uncoveredLines.length,
    totalLines: symbol.totalLines,
    coveredBranches: symbol.coveredBranches,
    uncoveredBranches: symbol.uncoveredBranches,
    totalBranches: symbol.totalBranches,
    survivingMutants,
    riskScore,
    riskBreakdown,
  };

  if (symbol.route !== undefined) {
    record.route = symbol.route;
  }
  if (symbol.parentName !== undefined) {
    record.parentName = symbol.parentName;
  }

  return record;
}
