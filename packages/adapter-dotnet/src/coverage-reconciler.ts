import {
  type BranchKind,
  type BranchSpan,
  computeFileRisk,
  computeSymbolRisk,
  type RiskBreakdown,
  type SymbolKind,
  type SymbolRecord,
  type SymbolVisibility,
} from "@ata/shared";
import { computeTruncatedPct } from "./coverage-math.js";
import type {
  RoslynBranchKind,
  RoslynBranchNode,
  RoslynFileAst,
  RoslynSymbol,
} from "./roslyn-bridge.js";
import type {
  DotNetBranchHit,
  DotNetCoverageReport,
  DotNetFileCoverage,
  DotNetMethodCoverage,
} from "./types.js";

export interface ReconcileDotNetOptions {
  commits90d?: number;
  inCurrentDiff?: boolean;
}

export interface ReconciledDotNetErrorPath {
  kind: "catch" | "throw" | "guard";
  exceptionType?: string;
  startLine: number;
  endLine: number;
  column: number;
  endColumn: number;
  symbolName?: string;
  symbolFullName?: string;
  description: string;
  coveredLines: number[];
  uncoveredLines: number[];
  isCovered: boolean;
  isUncovered: boolean;
}

export interface ReconciledDotNetSymbol extends SymbolRecord {
  fullName: string;
  isZeroCoveragePublic: boolean;
  isAutoPropertyDto: boolean;
  coveredLineNumbers: number[];
  uncoveredLineNumbers: number[];
  partialBranches: BranchSpan[];
  errorPaths: ReconciledDotNetErrorPath[];
  uncoveredErrorPaths: ReconciledDotNetErrorPath[];
  demangledFrom?: string[];
}

export interface ReconciledDotNetFile {
  path: string;
  isAutoPropertyDto: boolean;
  totalLines: number;
  coveredLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  symbols: ReconciledDotNetSymbol[];
  branches: BranchSpan[];
  partialBranches: BranchSpan[];
  errorPaths: ReconciledDotNetErrorPath[];
  uncoveredErrorPaths: ReconciledDotNetErrorPath[];
  riskScore: number;
}

function mapRoslynBranchKind(kind: RoslynBranchKind, operator?: string): BranchKind {
  switch (kind) {
    case "if":
      return "if";
    case "ternary":
      return "ternary";
    case "logical":
      return operator === "||" ? "logical-or" : "logical-and";
    case "nullish":
      return operator === "?." ? "optional-chaining" : "nullish-coalescing";
    case "switch":
      return "switch";
    case "pattern":
      return "pattern-match";
    case "guard":
      return "guard";
    case "catch":
      return "catch";
  }
}

function mapRoslynSymbolKind(kind: RoslynSymbol["kind"]): SymbolKind {
  switch (kind) {
    case "endpoint":
      return "endpoint";
    case "constructor":
      return "constructor";
    case "class":
    case "record":
      return "class";
    default:
      return "method";
  }
}

function mapRoslynVisibility(visibility: RoslynSymbol["visibility"]): SymbolVisibility {
  return visibility === "public" ? "public" : "internal";
}

function findMatchingMethod(
  symbol: RoslynSymbol,
  coverage?: DotNetFileCoverage,
): DotNetMethodCoverage | undefined {
  if (!coverage) {
    return undefined;
  }

  const exactFull = coverage.methods.find((m) => m.fullName === symbol.fullName);
  if (exactFull) {
    return exactFull;
  }

  const exactPair = coverage.methods.find(
    (m) => m.declaringType === symbol.declaringType && m.name === symbol.name,
  );
  if (exactPair) {
    return exactPair;
  }

  const displayName = symbol.shortTypeName ? `${symbol.shortTypeName}.${symbol.name}` : symbol.name;
  const exactDisplay = coverage.methods.find((m) => m.displayName === displayName);
  if (exactDisplay) {
    return exactDisplay;
  }

  // Fallback for Minimal API lambdas or renamed local handlers: best overlapping method.
  let best: DotNetMethodCoverage | undefined;
  let bestOverlap = 0;

  for (const method of coverage.methods) {
    let overlap = 0;
    for (const lineKey of Object.keys(method.lineHits)) {
      const line = Number(lineKey);
      if (line >= symbol.startLine && line <= symbol.endLine) {
        overlap += 1;
      }
    }
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = method;
    }
  }

  return best;
}

function collectLineHitsInRange(
  lineHits: Readonly<Record<number, number>>,
  startLine: number,
  endLine: number,
): { covered: number[]; uncovered: number[] } {
  const covered: number[] = [];
  const uncovered: number[] = [];

  for (const [lineKey, hits] of Object.entries(lineHits)) {
    const line = Number(lineKey);
    if (!Number.isInteger(line) || line < startLine || line > endLine) {
      continue;
    }
    if (hits > 0) {
      covered.push(line);
    } else {
      uncovered.push(line);
    }
  }

  covered.sort((a, b) => a - b);
  uncovered.sort((a, b) => a - b);
  return { covered, uncovered };
}

function findUncoveredLinesInSpan(
  lineHits: Readonly<Record<number, number>>,
  startLine: number,
  endLine: number,
): number[] {
  const uncovered: number[] = [];
  for (let line = startLine; line <= endLine; line++) {
    const hits = lineHits[line];
    if (hits === 0) {
      uncovered.push(line);
    }
  }
  return uncovered;
}

function buildMissedSummary(
  node: RoslynBranchNode,
  hit: DotNetBranchHit,
  uncoveredArmLines: readonly number[],
): string | undefined {
  const missedCount = Math.max(0, hit.totalArms - hit.coveredArms);
  if (missedCount === 0) {
    return undefined;
  }

  const ratioText = `${hit.coveredArms}/${hit.totalArms} paths covered`;
  const op = node.operator ?? node.kind;

  if (node.kind === "switch") {
    const armSuffix =
      uncoveredArmLines.length > 0 ? `; uncovered line(s): ${uncoveredArmLines.join(", ")}` : "";
    return `Switch expression/statement on line ${node.line} partially covered (${ratioText})${armSuffix}`;
  }

  if (node.kind === "nullish" && op === "??") {
    return `Fallback right-hand side of '??' on line ${node.line} never executed (${ratioText})`;
  }

  if (node.kind === "nullish" && op === "?.") {
    return `Null-conditional branch of '?.' on line ${node.line} only partially executed (${ratioText})`;
  }

  if (node.kind === "ternary") {
    return `True or false branch of ternary '?:' on line ${node.line} never executed (${ratioText})`;
  }

  if (node.kind === "logical") {
    return `Short-circuit or right-hand branch of '${op}' on line ${node.line} never executed (${ratioText})`;
  }

  if (node.kind === "guard") {
    return `Guard clause branch on line ${node.line} only partially executed (${ratioText})`;
  }

  return `Branch '${op}' on line ${node.line} only partially executed (${ratioText})`;
}

function reconcileBranchNodes(
  astBranches: readonly RoslynBranchNode[],
  coverageBranches: readonly DotNetBranchHit[],
  lineHits: Readonly<Record<number, number>>,
): { branches: BranchSpan[]; partialBranches: BranchSpan[] } {
  const branchByLine = new Map<number, DotNetBranchHit>();
  for (const hit of coverageBranches) {
    branchByLine.set(hit.line, hit);
  }

  const matchedLines = new Set<number>();
  const spans: BranchSpan[] = [];

  for (let i = 0; i < astBranches.length; i++) {
    const node = astBranches[i];
    if (!node) {
      continue;
    }

    const hit = branchByLine.get(node.line);
    if (!hit) {
      continue;
    }

    matchedLines.add(node.line);
    const uncoveredArmLines =
      node.kind === "switch" ? findUncoveredLinesInSpan(lineHits, node.line + 1, node.endLine) : [];
    const missedDescription = buildMissedSummary(node, hit, uncoveredArmLines);

    spans.push({
      id: `branch-${node.line}-${node.column}-${i}`,
      line: node.line,
      column: node.column,
      endLine: node.endLine,
      endColumn: node.endColumn,
      kind: mapRoslynBranchKind(node.kind, node.operator),
      expression: node.expression,
      hits: hit.hits,
      coveredArms: hit.coveredArms,
      totalArms: hit.totalArms,
      ...(missedDescription ? { missedDescription } : {}),
      isPartial: hit.isPartial,
    });
  }

  // Keep any coverage branch line that did not directly align with an AST branch start line.
  for (const hit of coverageBranches) {
    if (matchedLines.has(hit.line)) {
      continue;
    }
    const missedCount = Math.max(0, hit.totalArms - hit.coveredArms);
    spans.push({
      id: hit.id,
      line: hit.line,
      kind: "other",
      hits: hit.hits,
      coveredArms: hit.coveredArms,
      totalArms: hit.totalArms,
      ...(missedCount > 0
        ? {
            missedDescription: `${missedCount} of ${hit.totalArms} branch path(s) uncovered (${hit.conditionCoveragePct}%)`,
          }
        : {}),
      isPartial: hit.isPartial,
    });
  }

  spans.sort((a, b) => (a.line !== b.line ? a.line - b.line : (a.column ?? 0) - (b.column ?? 0)));
  const partialBranches = spans.filter(
    (span) => span.isPartial || (span.coveredArms === 0 && span.totalArms > 0),
  );

  return { branches: spans, partialBranches };
}

function reconcileErrorPaths(
  ast: RoslynFileAst,
  lineHits: Readonly<Record<number, number>>,
): ReconciledDotNetErrorPath[] {
  const result: ReconciledDotNetErrorPath[] = [];

  for (const errPath of ast.errorPaths) {
    const { covered, uncovered } = collectLineHitsInRange(
      lineHits,
      errPath.startLine,
      errPath.endLine,
    );

    const hasHitsData = covered.length > 0 || uncovered.length > 0;
    const isCovered = covered.length > 0;
    const isUncovered = hasHitsData && covered.length === 0 && uncovered.length > 0;

    result.push({
      kind: errPath.kind,
      ...(errPath.exceptionType ? { exceptionType: errPath.exceptionType } : {}),
      startLine: errPath.startLine,
      endLine: errPath.endLine,
      column: errPath.column,
      endColumn: errPath.endColumn,
      ...(errPath.symbolName ? { symbolName: errPath.symbolName } : {}),
      ...(errPath.symbolFullName ? { symbolFullName: errPath.symbolFullName } : {}),
      description: errPath.description,
      coveredLines: covered,
      uncoveredLines: uncovered,
      isCovered,
      isUncovered,
    });
  }

  return result;
}

/**
 * Reconciles a single file's Roslyn AST metadata against its demangled `.NET` coverage record,
 * producing `SymbolRecord`-compatible symbols with exact uncovered lines, partial branches,
 * uncovered error paths, and log-damped Risk Scores ready for T13's advisory engine.
 */
export function reconcileDotNetFile(
  ast: RoslynFileAst,
  coverage?: DotNetFileCoverage,
  options: ReconcileDotNetOptions = {},
): ReconciledDotNetFile {
  const commits90d = options.commits90d ?? 0;
  const inCurrentDiff = options.inCurrentDiff ?? false;
  const fileLineHits = coverage?.lineHits ?? {};
  const fileBranches = coverage?.branches ?? [];

  const fileErrorPaths = reconcileErrorPaths(ast, fileLineHits);
  const { branches: allFileBranches, partialBranches: allPartialBranches } = reconcileBranchNodes(
    ast.branches,
    fileBranches,
    fileLineHits,
  );

  // Only emit executable/callable symbols (methods, endpoints, constructors) for risk triage.
  const callableSymbols = ast.symbols.filter(
    (s) => s.kind === "method" || s.kind === "endpoint" || s.kind === "constructor",
  );

  const reconciledSymbols: ReconciledDotNetSymbol[] = callableSymbols.map((sym) => {
    const matchedMethod = findMatchingMethod(sym, coverage);
    const rangeHits = collectLineHitsInRange(fileLineHits, sym.startLine, sym.endLine);

    const coveredLineNumbers = matchedMethod?.coveredLines ?? rangeHits.covered;
    const uncoveredLineNumbers = matchedMethod?.uncoveredLines ?? rangeHits.uncovered;
    const coveredLines = coveredLineNumbers.length;
    const uncoveredLines = uncoveredLineNumbers.length;
    const totalLines = coveredLines + uncoveredLines;

    const symBranchHits =
      matchedMethod?.branches ??
      fileBranches.filter((b) => b.line >= sym.startLine && b.line <= sym.endLine);
    const symAstBranches = ast.branches.filter(
      (b) => b.line >= sym.startLine && b.line <= sym.endLine,
    );
    const { partialBranches: symPartialBranches } = reconcileBranchNodes(
      symAstBranches,
      symBranchHits,
      matchedMethod?.lineHits ?? fileLineHits,
    );

    const coveredBranches = symBranchHits.reduce((sum, b) => sum + b.coveredArms, 0);
    const totalBranches = symBranchHits.reduce((sum, b) => sum + b.totalArms, 0);
    const uncoveredBranches = Math.max(0, totalBranches - coveredBranches);

    const visibility = mapRoslynVisibility(sym.visibility);
    const isZeroCoveragePublic = visibility === "public" && totalLines > 0 && coveredLines === 0;

    const { riskScore, riskBreakdown } = computeSymbolRisk({
      uncoveredLines,
      uncoveredBranches,
      survivingMutants: 0,
      isZeroCoveragePublic,
      cyclomaticComplexity: sym.cyclomaticComplexity,
      commits90d,
      inCurrentDiff,
      visibility,
    });

    const symErrorPaths = fileErrorPaths.filter(
      (ep) => ep.startLine >= sym.startLine && ep.endLine <= sym.endLine,
    );
    const symUncoveredErrorPaths = symErrorPaths.filter((ep) => ep.isUncovered);

    const enrichedBreakdown: RiskBreakdown = {
      ...riskBreakdown,
      uncoveredLines,
      uncoveredBranches,
      survivingMutants: 0,
      isZeroCoveragePublic,
      cyclomaticComplexity: sym.cyclomaticComplexity,
      commits90d,
      inCurrentDiff,
    };

    const displayName = sym.shortTypeName ? `${sym.shortTypeName}.${sym.name}` : sym.name;

    return {
      id: sym.fullName,
      name: displayName,
      fullName: sym.fullName,
      kind: mapRoslynSymbolKind(sym.kind),
      visibility,
      isExported: sym.isExported,
      isEndpoint: sym.isEndpoint,
      startLine: sym.startLine,
      endLine: sym.endLine,
      parameters: sym.parameters,
      cyclomaticComplexity: sym.cyclomaticComplexity,
      coveredLines,
      uncoveredLines,
      totalLines,
      coveredBranches,
      uncoveredBranches,
      totalBranches,
      survivingMutants: 0,
      riskScore,
      riskBreakdown: enrichedBreakdown,
      ...(sym.route ? { route: sym.route } : {}),
      ...(sym.declaringType ? { parentName: sym.declaringType } : {}),
      isZeroCoveragePublic,
      isAutoPropertyDto: ast.isAutoPropertyDto,
      coveredLineNumbers,
      uncoveredLineNumbers,
      partialBranches: symPartialBranches,
      errorPaths: symErrorPaths,
      uncoveredErrorPaths: symUncoveredErrorPaths,
      ...(matchedMethod?.isDemangled ? { demangledFrom: matchedMethod.originalEntries } : {}),
    };
  });

  reconciledSymbols.sort((a, b) => b.riskScore - a.riskScore || a.startLine - b.startLine);

  const totalLines = coverage?.totalLines ?? 0;
  const coveredLines = coverage?.coveredLines.length ?? 0;
  const totalBranches = coverage?.totalBranches ?? 0;
  const coveredBranches = coverage?.coveredBranches ?? 0;

  return {
    path: coverage?.path ?? ast.file,
    isAutoPropertyDto: ast.isAutoPropertyDto,
    totalLines,
    coveredLines,
    lineCoveragePct: coverage?.lineCoveragePct ?? computeTruncatedPct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchCoveragePct:
      coverage?.branchCoveragePct ?? computeTruncatedPct(coveredBranches, totalBranches),
    symbols: reconciledSymbols,
    branches: allFileBranches,
    partialBranches: allPartialBranches,
    errorPaths: fileErrorPaths,
    uncoveredErrorPaths: fileErrorPaths.filter((ep) => ep.isUncovered),
    riskScore: computeFileRisk(reconciledSymbols.map((s) => s.riskScore)),
  };
}

/**
 * Batch reconciles Roslyn AST results against a {@link DotNetCoverageReport}, matching files
 * by exact path or longest POSIX suffix.
 */
export function reconcileDotNetFiles(
  astFiles: readonly RoslynFileAst[],
  coverageReport: DotNetCoverageReport,
  options: ReconcileDotNetOptions = {},
): ReconciledDotNetFile[] {
  const byExactPath = new Map<string, DotNetFileCoverage>();
  for (const cov of coverageReport.files) {
    byExactPath.set(cov.path.replace(/\\/g, "/"), cov);
  }

  return astFiles.map((ast) => {
    const posixAst = ast.file.replace(/\\/g, "/");
    let matched = byExactPath.get(posixAst);

    if (!matched) {
      for (const cov of coverageReport.files) {
        const covPosix = cov.path.replace(/\\/g, "/");
        if (posixAst.endsWith(`/${covPosix}`) || posixAst === covPosix) {
          matched = cov;
          break;
        }
      }
    }

    return reconcileDotNetFile(ast, matched, options);
  });
}
