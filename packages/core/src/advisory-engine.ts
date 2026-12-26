import {
  type AdvisoryCategory,
  type AdvisoryItem,
  type AdvisorySeverity,
  type BranchKind,
  type BranchSpan,
  computeFileRisk,
  computeSymbolRisk,
  type Ecosystem,
  type FileAnalysisRecord,
  type SurvivingMutant,
  type SymbolKind,
  type SymbolRecord,
  type SymbolVisibility,
} from "@ata/shared";

/**
 * Error-handling or guard construct kind recognized by the deterministic advisory rules.
 * Compatible with both `@ata/adapter-node-ts` (`ReconciledErrorPath`) and
 * `@ata/adapter-dotnet` (`ReconciledDotNetErrorPath`).
 */
export type AdvisoryErrorPathKind = "catch" | "throw" | "promise-catch" | "guard";

/**
 * Minimal error-path input accepted by {@link rankAndAdviseFile}.
 */
export interface AdvisoryErrorPathInput {
  id?: string;
  kind: AdvisoryErrorPathKind;
  /** 1-indexed start line of the construct. */
  startLine: number;
  /** 1-indexed end line of the construct. */
  endLine: number;
  /** Optional 1-indexed start line of the handler body (e.g. `.catch()` callback). */
  bodyStartLine?: number;
  /** Optional 1-indexed end line of the handler body. */
  bodyEndLine?: number;
  /** Exception type name for C# `catch (FooException)` blocks when available. */
  exceptionType?: string;
  /** Source expression snippet (TS reconciler). */
  expression?: string;
  /** Preformatted description (.NET reconciler). */
  description?: string;
  symbolId?: string;
  symbolName?: string;
  coveredLines?: readonly number[];
  uncoveredLines?: readonly number[];
}

/**
 * Minimal branch input compatible with `@ata/shared` {@link BranchSpan} and reconcilers
 * providing either `missedDescription` or `missedSummary`.
 */
export interface AdvisoryBranchInput extends BranchSpan {
  missedSummary?: string;
}

/**
 * Minimal symbol metadata compatible with both TS `ReconciledSymbol`,
 * .NET `ReconciledDotNetSymbol`, and optional T17 mutation results.
 */
export interface AdvisorySymbolInput {
  id: string;
  name: string;
  kind: SymbolKind;
  visibility: SymbolVisibility;
  isExported: boolean;
  isEndpoint?: boolean;
  route?: string;
  parentName?: string;
  startLine: number;
  endLine: number;
  parameters?: readonly string[];
  cyclomaticComplexity: number;
  /** Count or exact covered 1-indexed line numbers. */
  coveredLines: number | readonly number[];
  /** Count or exact uncovered 1-indexed line numbers. */
  uncoveredLines: number | readonly number[];
  totalLines?: number;
  /** Optional explicit line-number arrays (as emitted by `.NET` reconciler). */
  coveredLineNumbers?: readonly number[];
  uncoveredLineNumbers?: readonly number[];
  coveredBranches?: number;
  uncoveredBranches?: number;
  totalBranches?: number;
  branches?: readonly AdvisoryBranchInput[];
  partialBranches?: readonly AdvisoryBranchInput[];
  uncoveredErrorPaths?: readonly AdvisoryErrorPathInput[];
  isZeroCoveragePublic?: boolean;
  isAutoPropertyDto?: boolean;
  /**
   * Optional surviving mutants attached to this symbol (array for T17 integration, or
   * pre-counted number for direct compatibility with `SymbolRecord`).
   */
  survivingMutants?: number | readonly SurvivingMutant[];
}

/**
 * Decoupled per-file input for the Risk Score ranking engine and V1 deterministic
 * advisory rules. Compatible with both TS and .NET reconciled outputs without
 * importing either adapter package.
 */
export interface AdvisoryEngineInput {
  relativePath: string;
  ecosystem: Ecosystem;
  gitChurn90d?: number;
  changedLinesInDiff?: readonly number[];
  isCoverageStale?: boolean;
  linkedTestFiles?: readonly string[];
  lineCoveragePct: number;
  branchCoveragePct: number;
  executedLines: readonly number[];
  uncoveredLines: readonly number[];
  totalLines?: number;
  totalBranches?: number;
  coveredBranches?: number;
  branches?: readonly AdvisoryBranchInput[];
  partialBranches?: readonly AdvisoryBranchInput[];
  uncoveredErrorPaths?: readonly AdvisoryErrorPathInput[];
  symbols: readonly AdvisorySymbolInput[];
  isAutoPropertyDto?: boolean;
  /** Optional file-level surviving mutants emitted by T17 Stryker audits. */
  survivingMutants?: readonly SurvivingMutant[];
  lineHits?: Readonly<Record<string, number>>;
  sourceRebasedFrom?: string;
  coverageReportPath?: string;
  sourceMtimeMs?: number;
  reportMtimeMs?: number;
  excluded?: boolean;
  exclusionReason?: string;
}

/**
 * Options controlling {@link rankAndAdviseFiles}.
 */
export interface AdvisoryEngineOptions {
  /** Whether to retain files marked `excluded: true` in output (default: false). */
  includeExcluded?: boolean;
}

/**
 * Flat symbol entry returned alongside ranked files for cross-repo triage views.
 */
export interface RankedSymbolEntry extends SymbolRecord {
  filePath: string;
  ecosystem: Ecosystem;
  isAutoPropertyDto: boolean;
  advisories: AdvisoryItem[];
}

/**
 * Ranked per-file result conforming directly to `@ata/shared` {@link FileAnalysisRecord}.
 */
export type RankedFileResult = FileAnalysisRecord;

/**
 * Combined output of {@link rankAndAdviseFiles}.
 */
export interface AdvisoryEngineResult {
  files: RankedFileResult[];
  rankedSymbols: RankedSymbolEntry[];
  advisories: AdvisoryItem[];
}

const SEVERITY_RANK: Readonly<Record<AdvisorySeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const ACTIVE_MUTANT_STATUSES = new Set<SurvivingMutant["status"]>(["Survived", "NoCoverage"]);

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

function normalizePath(rawPath: string): string {
  return rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function uniqueSortedLines(lines: readonly number[]): number[] {
  const seen = new Set<number>();
  for (const line of lines) {
    if (Number.isInteger(line) && line > 0) {
      seen.add(line);
    }
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * Deterministic 64-bit FNV-1a hex digest (8 bytes / 16 hex chars) implemented without
 * platform-specific APIs so advisory IDs are stable across runs and environments.
 */
function deterministicHash(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;

  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }

  return hash.toString(16).padStart(16, "0").slice(0, 12);
}

function buildAdvisoryId(
  filePath: string,
  category: AdvisoryCategory,
  startLine: number,
  endLine: number,
  discriminator: string,
): string {
  const key = `${filePath}|${category}|${startLine}|${endLine}|${discriminator}`;
  return `adv-${category}-${deterministicHash(key)}`;
}

function groupContiguousLines(lines: readonly number[]): Array<{ start: number; end: number }> {
  if (lines.length === 0) {
    return [];
  }

  const sorted = uniqueSortedLines(lines);
  const first = sorted[0];
  if (first === undefined) {
    return [];
  }

  const ranges: Array<{ start: number; end: number }> = [];
  let start = first;
  let end = first;

  for (let i = 1; i < sorted.length; i += 1) {
    const current = sorted[i];
    if (current === undefined) {
      continue;
    }
    if (current === end + 1) {
      end = current;
    } else {
      ranges.push({ start, end });
      start = current;
      end = current;
    }
  }

  ranges.push({ start, end });
  return ranges;
}

function rangeOverlapsDiff(
  startLine: number,
  endLine: number,
  changedLineSet: ReadonlySet<number>,
): boolean {
  if (changedLineSet.size === 0) {
    return false;
  }
  const safeEnd = Math.max(startLine, endLine);
  for (let line = startLine; line <= safeEnd; line += 1) {
    if (changedLineSet.has(line)) {
      return true;
    }
  }
  return false;
}

function countLinesField(value: number | readonly number[]): number {
  if (Array.isArray(value)) {
    return uniqueSortedLines(value).length;
  }
  return Math.max(0, Math.trunc(value as number));
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(100, Math.max(0, value));
}

function isAutoPropertySymbol(
  symbol: AdvisorySymbolInput,
  fileIsAutoPropertyDto: boolean,
): boolean {
  return fileIsAutoPropertyDto || symbol.isAutoPropertyDto === true;
}

function isZeroCoveragePublicSymbol(
  symbol: AdvisorySymbolInput,
  fileIsAutoPropertyDto: boolean,
  fileHasNoExecutedLines: boolean,
  coveredLineCount: number,
  uncoveredLineCount: number,
  totalLineCount: number,
): boolean {
  if (isAutoPropertySymbol(symbol, fileIsAutoPropertyDto)) {
    return false;
  }
  if (symbol.kind === "class" || symbol.kind === "property") {
    return false;
  }
  if (coveredLineCount > 0) {
    return false;
  }
  if (symbol.isZeroCoveragePublic === true) {
    return true;
  }

  const isPublicEntry =
    symbol.isExported || symbol.isEndpoint === true || symbol.visibility === "public";
  return isPublicEntry && (totalLineCount > 0 || uncoveredLineCount > 0 || fileHasNoExecutedLines);
}

function findEnclosingSymbol(
  symbols: readonly AdvisorySymbolInput[],
  startLine: number,
  endLine: number,
  preferredId?: string,
  preferredName?: string,
): AdvisorySymbolInput | undefined {
  if (preferredId !== undefined) {
    const byId = symbols.find((s) => s.id === preferredId && s.kind !== "class");
    if (byId !== undefined) {
      return byId;
    }
  }

  if (preferredName !== undefined) {
    const byName = symbols.find((s) => s.name === preferredName && s.kind !== "class");
    if (byName !== undefined) {
      return byName;
    }
  }

  let best: AdvisorySymbolInput | undefined;
  let bestSpan = Number.POSITIVE_INFINITY;

  for (const sym of symbols) {
    if (sym.kind === "class") {
      continue;
    }
    if (startLine <= sym.endLine && endLine >= sym.startLine) {
      const span = sym.endLine - sym.startLine;
      const containsFully = startLine >= sym.startLine && endLine <= sym.endLine;
      if (containsFully && span < bestSpan) {
        best = sym;
        bestSpan = span;
      } else if (best === undefined) {
        best = sym;
      }
    }
  }

  return best;
}

function toNormalizedBranchSpan(branch: AdvisoryBranchInput): BranchSpan {
  const missedDescription = branch.missedSummary ?? branch.missedDescription;
  const span: BranchSpan = {
    id: branch.id,
    line: branch.line,
    kind: branch.kind,
    hits: [...branch.hits],
    coveredArms: branch.coveredArms,
    totalArms: branch.totalArms,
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
  if (branch.expression !== undefined) {
    span.expression = branch.expression;
  }
  if (branch.branchIndex !== undefined) {
    span.branchIndex = branch.branchIndex;
  }
  if (missedDescription !== undefined) {
    span.missedDescription = missedDescription;
  }

  return span;
}

function branchDedupKey(branch: AdvisoryBranchInput): string {
  return `${branch.line}:${branch.column ?? ""}:${branch.kind}:${branch.branchIndex ?? ""}`;
}

function collectBranches(input: AdvisoryEngineInput): AdvisoryBranchInput[] {
  const byKey = new Map<string, AdvisoryBranchInput>();
  const add = (branch: AdvisoryBranchInput) => {
    const key = branchDedupKey(branch);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, branch);
      return;
    }
    // Prefer entry carrying richer missedSummary/missedDescription metadata.
    const existingSummary = existing.missedSummary ?? existing.missedDescription;
    const candidateSummary = branch.missedSummary ?? branch.missedDescription;
    if (existingSummary === undefined && candidateSummary !== undefined) {
      byKey.set(key, branch);
    }
  };

  for (const branch of input.branches ?? []) {
    add(branch);
  }
  for (const branch of input.partialBranches ?? []) {
    add(branch);
  }
  for (const sym of input.symbols) {
    for (const branch of sym.branches ?? []) {
      add(branch);
    }
    for (const branch of sym.partialBranches ?? []) {
      add(branch);
    }
  }

  return [...byKey.values()].sort(
    (a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0) || a.id.localeCompare(b.id),
  );
}

function collectActiveMutants(
  input: AdvisoryEngineInput,
): Array<{ mutant: SurvivingMutant; symbol?: AdvisorySymbolInput }> {
  const byKey = new Map<string, { mutant: SurvivingMutant; symbol?: AdvisorySymbolInput }>();

  const addMutant = (mutant: SurvivingMutant, explicitSymbol?: AdvisorySymbolInput) => {
    if (!ACTIVE_MUTANT_STATUSES.has(mutant.status)) {
      return;
    }
    const key = mutant.id;
    const resolvedSymbol =
      explicitSymbol ??
      findEnclosingSymbol(
        input.symbols,
        mutant.startLine,
        mutant.endLine,
        mutant.symbolId,
        mutant.symbolName,
      );
    const existing = byKey.get(key);
    if (existing === undefined || (existing.symbol === undefined && resolvedSymbol !== undefined)) {
      byKey.set(
        key,
        resolvedSymbol !== undefined ? { mutant, symbol: resolvedSymbol } : { mutant },
      );
    }
  };

  for (const sym of input.symbols) {
    if (Array.isArray(sym.survivingMutants)) {
      for (const mutant of sym.survivingMutants) {
        addMutant(mutant, sym);
      }
    }
  }

  for (const mutant of input.survivingMutants ?? []) {
    addMutant(mutant);
  }

  return [...byKey.values()];
}

function errorPathDedupKey(err: AdvisoryErrorPathInput): string {
  return `${err.kind}:${err.startLine}:${err.endLine}:${err.exceptionType ?? ""}`;
}

function collectUncoveredErrorPaths(
  input: AdvisoryEngineInput,
): Array<{ errorPath: AdvisoryErrorPathInput; symbol?: AdvisorySymbolInput }> {
  const byKey = new Map<
    string,
    { errorPath: AdvisoryErrorPathInput; symbol?: AdvisorySymbolInput }
  >();

  const add = (errorPath: AdvisoryErrorPathInput, explicitSymbol?: AdvisorySymbolInput) => {
    const key = errorPathDedupKey(errorPath);
    const resolvedSymbol =
      explicitSymbol ??
      findEnclosingSymbol(
        input.symbols,
        errorPath.startLine,
        errorPath.endLine,
        errorPath.symbolId,
        errorPath.symbolName,
      );
    const existing = byKey.get(key);
    if (existing === undefined || (existing.symbol === undefined && resolvedSymbol !== undefined)) {
      byKey.set(
        key,
        resolvedSymbol !== undefined ? { errorPath, symbol: resolvedSymbol } : { errorPath },
      );
    }
  };

  for (const sym of input.symbols) {
    for (const err of sym.uncoveredErrorPaths ?? []) {
      add(err, sym);
    }
  }

  for (const err of input.uncoveredErrorPaths ?? []) {
    add(err);
  }

  return [...byKey.values()];
}

function buildErrorPathAdvisory(
  filePath: string,
  errorPath: AdvisoryErrorPathInput,
  symbol: AdvisorySymbolInput | undefined,
  linkedTestFiles: readonly string[],
  riskContribution: number | undefined,
): AdvisoryItem {
  const startLine = errorPath.startLine;
  const endLine = Math.max(startLine, errorPath.endLine);
  const snippet = errorPath.expression ?? errorPath.description;

  let title: string;
  let message: string;
  let remediationHint: string;

  if (errorPath.kind === "catch") {
    const catchLabel = errorPath.exceptionType
      ? `catch (${errorPath.exceptionType})`
      : errorPath.expression?.startsWith("catch")
        ? errorPath.expression
        : "catch block";
    title = errorPath.exceptionType
      ? `Untested catch (${errorPath.exceptionType})`
      : "Untested catch block";
    message = `Line ${startLine}: \`${catchLabel}\` never executed.`;
    remediationHint = errorPath.exceptionType
      ? `Line ${startLine}: \`${catchLabel}\` never executed — add a failing mock/dependency test that throws ${errorPath.exceptionType}.`
      : `Line ${startLine}: \`${catchLabel}\` never executed — add a failing mock/dependency test that triggers this error handler.`;
  } else if (errorPath.kind === "promise-catch") {
    title = "Untested promise .catch() handler";
    message = `Line ${startLine}: \`.catch(...)\` rejection handler never executed.`;
    remediationHint = `Line ${startLine}: \`.catch(...)\` rejection handler never executed — simulate a rejected promise in a test.`;
  } else if (errorPath.kind === "throw") {
    const label = errorPath.expression ?? errorPath.description ?? "throw statement";
    title = "Untested throw path";
    message = `Line ${startLine}: \`${label}\` never executed.`;
    remediationHint = `Line ${startLine}: \`${label}\` never executed — add a test covering the failure condition that throws here.`;
  } else {
    const label = errorPath.expression ?? errorPath.description ?? "guard clause";
    title = "Untested guard clause";
    message = `Line ${startLine}: guard clause \`${label}\` never executed.`;
    remediationHint = `Line ${startLine}: guard clause \`${label}\` never executed — add an invalid/empty input test that triggers the early exit.`;
  }

  const item: AdvisoryItem = {
    id: buildAdvisoryId(
      filePath,
      "untested-error-path",
      startLine,
      endLine,
      `${errorPath.kind}:${errorPath.exceptionType ?? snippet ?? ""}`,
    ),
    filePath,
    category: "untested-error-path",
    severity: "high",
    title,
    message,
    remediationHint,
    startLine,
    endLine,
    linkedTestFiles: [...linkedTestFiles],
  };

  if (symbol !== undefined) {
    item.symbolId = symbol.id;
    item.symbolName = symbol.name;
  }
  if (snippet !== undefined && snippet.length > 0) {
    item.snippet = snippet;
  }
  if (riskContribution !== undefined && riskContribution > 0) {
    item.riskContribution = round4(riskContribution);
  }

  return item;
}

function formatBranchKindLabel(kind: BranchKind): string {
  switch (kind) {
    case "nullish-coalescing":
      return "nullish-coalescing ('??')";
    case "optional-chaining":
      return "optional-chaining ('?.')";
    case "ternary":
      return "ternary ('?:')";
    case "logical-and":
      return "logical '&&'";
    case "logical-or":
      return "logical '||'";
    case "switch":
      return "switch";
    case "pattern-match":
      return "pattern match";
    case "guard":
      return "guard";
    case "catch":
      return "catch";
    case "if":
      return "'if'";
    default:
      return "conditional";
  }
}

function buildFallbackBranchSummary(branch: AdvisoryBranchInput): string {
  const uncoveredArms = Math.max(0, branch.totalArms - branch.coveredArms);
  return `${formatBranchKindLabel(branch.kind)} on line ${branch.line} only partially covered (${branch.coveredArms}/${branch.totalArms} paths; ${uncoveredArms} missed)`;
}

function buildBranchRemediationHint(branch: AdvisoryBranchInput, missedSummary: string): string {
  switch (branch.kind) {
    case "nullish-coalescing":
      return `${missedSummary} — add a test passing \`null\` or \`undefined\` to exercise the fallback value.`;
    case "optional-chaining":
      return `${missedSummary} — add a test with a null/undefined receiver to cover the short-circuit path.`;
    case "ternary":
      return `${missedSummary} — add a test covering the unexecuted arm of the ternary expression.`;
    case "logical-and":
    case "logical-or":
      return `${missedSummary} — add a test covering both short-circuit and right-hand evaluation paths.`;
    case "switch":
    case "pattern-match":
      return `${missedSummary} — add parameterized tests for each uncovered case/arm (including default/discard).`;
    case "guard":
      return `${missedSummary} — add a test that exercises both the early-exit and pass-through paths.`;
    default:
      return `${missedSummary} — add a test input that executes the missed branch outcome.`;
  }
}

function buildPartialBranchAdvisory(
  filePath: string,
  branch: AdvisoryBranchInput,
  symbol: AdvisorySymbolInput | undefined,
  linkedTestFiles: readonly string[],
  inDiff: boolean,
  riskContribution: number | undefined,
): AdvisoryItem {
  const startLine = branch.line;
  const endLine = Math.max(startLine, branch.endLine ?? startLine);
  const missedSummary =
    branch.missedSummary ?? branch.missedDescription ?? buildFallbackBranchSummary(branch);
  const kindLabel = formatBranchKindLabel(branch.kind);
  const title = inDiff ? `Partial ${kindLabel} branch (in diff)` : `Partial ${kindLabel} branch`;
  const message = inDiff ? `${missedSummary} (overlaps current Git diff).` : missedSummary;

  const item: AdvisoryItem = {
    id: buildAdvisoryId(
      filePath,
      "partial-branch",
      startLine,
      endLine,
      `${branch.kind}:${branch.column ?? ""}:${missedSummary}`,
    ),
    filePath,
    category: "partial-branch",
    severity: inDiff ? "high" : "medium",
    title,
    message,
    remediationHint: buildBranchRemediationHint(branch, missedSummary),
    startLine,
    endLine,
    linkedTestFiles: [...linkedTestFiles],
  };

  if (symbol !== undefined) {
    item.symbolId = symbol.id;
    item.symbolName = symbol.name;
  }
  if (branch.expression !== undefined && branch.expression.length > 0) {
    item.snippet = branch.expression;
  }
  if (riskContribution !== undefined && riskContribution > 0) {
    item.riskContribution = round4(riskContribution);
  }

  return item;
}

function buildZeroCoverageExportAdvisory(
  filePath: string,
  symbol: AdvisorySymbolInput,
  linkedTestFiles: readonly string[],
  riskContribution: number | undefined,
): AdvisoryItem {
  const isRoute =
    symbol.isEndpoint === true || symbol.kind === "endpoint" || symbol.kind === "route-handler";
  const hasLinkedTests = linkedTestFiles.length > 0;
  const targetLabel = symbol.route ? `${symbol.name} (${symbol.route})` : symbol.name;
  const kindLabel = isRoute ? "route/endpoint handler" : `exported ${symbol.kind}`;
  const testNote = hasLinkedTests
    ? `Linked test file(s): ${linkedTestFiles.join(", ")}.`
    : "No linked test files found.";

  const remediationHint = hasLinkedTests
    ? `Add test cases in ${linkedTestFiles[0]} invoking \`${symbol.name}\` (happy path and error/validation paths).`
    : `No linked test files found — create a dedicated test covering \`${targetLabel}\` (happy path and error/validation paths).`;

  const item: AdvisoryItem = {
    id: buildAdvisoryId(
      filePath,
      "zero-coverage-export",
      symbol.startLine,
      Math.max(symbol.startLine, symbol.endLine),
      `${symbol.id}:${symbol.route ?? ""}`,
    ),
    filePath,
    symbolId: symbol.id,
    symbolName: symbol.name,
    category: "zero-coverage-export",
    severity: "high",
    title: isRoute
      ? `Zero-coverage endpoint: ${targetLabel}`
      : `Zero-coverage ${symbol.kind}: ${symbol.name}`,
    message: `Public ${kindLabel} \`${targetLabel}\` has 0% test coverage. ${testNote}`,
    remediationHint,
    startLine: symbol.startLine,
    endLine: Math.max(symbol.startLine, symbol.endLine),
    linkedTestFiles: [...linkedTestFiles],
  };

  if (riskContribution !== undefined && riskContribution > 0) {
    item.riskContribution = round4(riskContribution);
  }

  return item;
}

function buildUncoveredDiffLineAdvisory(
  filePath: string,
  startLine: number,
  endLine: number,
  symbol: AdvisorySymbolInput | undefined,
  linkedTestFiles: readonly string[],
  reason: "uncovered-lines" | "partial-branch",
  detail?: string,
  riskContribution?: number,
): AdvisoryItem {
  const isSingleLine = startLine === endLine;
  const rangeLabel = isSingleLine ? `Line ${startLine}` : `Lines ${startLine}–${endLine}`;
  const title =
    reason === "partial-branch"
      ? `Partial branch in diff (${rangeLabel})`
      : `Uncovered diff (${rangeLabel})`;
  const message =
    reason === "partial-branch"
      ? `${rangeLabel} changed in the current Git diff has a partially covered branch${detail ? `: ${detail}` : "."}`
      : `${rangeLabel} changed in the current Git diff ${isSingleLine ? "was" : "were"} never executed by tests.`;
  const remediationHint =
    reason === "partial-branch"
      ? `Add a test exercising the missed branch outcome on ${rangeLabel.toLowerCase()} before merging.`
      : linkedTestFiles.length > 0
        ? `Add assertions in ${linkedTestFiles[0]} executing ${rangeLabel.toLowerCase()} introduced in this diff.`
        : `Add tests covering ${rangeLabel.toLowerCase()} introduced in this diff (no linked test files found).`;

  const item: AdvisoryItem = {
    id: buildAdvisoryId(
      filePath,
      "uncovered-diff-line",
      startLine,
      endLine,
      `${reason}:${symbol?.id ?? ""}`,
    ),
    filePath,
    category: "uncovered-diff-line",
    severity: "high",
    title,
    message,
    remediationHint,
    startLine,
    endLine,
    linkedTestFiles: [...linkedTestFiles],
  };

  if (symbol !== undefined) {
    item.symbolId = symbol.id;
    item.symbolName = symbol.name;
  }
  if (riskContribution !== undefined && riskContribution > 0) {
    item.riskContribution = round4(riskContribution);
  }

  return item;
}

function buildSurvivingMutantAdvisory(
  filePath: string,
  mutant: SurvivingMutant,
  symbol: AdvisorySymbolInput | undefined,
  linkedTestFiles: readonly string[],
  riskContribution: number | undefined,
): AdvisoryItem {
  const startLine = mutant.startLine;
  const endLine = Math.max(startLine, mutant.endLine);
  const mutationDetail =
    mutant.original !== undefined && mutant.replacement !== undefined
      ? `\`${mutant.original}\` → \`${mutant.replacement}\``
      : (mutant.description ?? mutant.mutatorName);
  const isBoundary =
    /equality|boundary|relational/i.test(mutant.mutatorName) ||
    (mutant.original !== undefined && /^(?:>=|<=|>|<)$/.test(mutant.original.trim()));
  const statusLabel = mutant.status === "NoCoverage" ? "No-coverage mutant" : "Surviving mutant";

  const remediationHint = isBoundary
    ? `Line ${startLine}: ${mutationDetail} survived — add a boundary test asserting the exact threshold value (e.g., equal to the limit and one step below/above).`
    : `Line ${startLine}: ${mutationDetail} survived — strengthen test assertions so changing this behavior fails a test.`;

  const item: AdvisoryItem = {
    id: buildAdvisoryId(filePath, "surviving-mutant", startLine, endLine, mutant.id),
    filePath,
    category: "surviving-mutant",
    severity: "high",
    title: `${statusLabel}: ${mutant.mutatorName}`,
    message: `Line ${startLine}: ${mutant.mutatorName} mutant (${mutationDetail}) was not killed by existing tests.`,
    remediationHint,
    startLine,
    endLine,
    linkedTestFiles: [...linkedTestFiles],
  };

  if (symbol !== undefined) {
    item.symbolId = symbol.id;
    item.symbolName = symbol.name;
  }
  if (mutant.original !== undefined && mutant.original.length > 0) {
    item.snippet = mutant.original;
  }
  if (riskContribution !== undefined && riskContribution > 0) {
    item.riskContribution = round4(riskContribution);
  }

  return item;
}

function deduplicateAndSortAdvisories(items: readonly AdvisoryItem[]): AdvisoryItem[] {
  const byKey = new Map<string, AdvisoryItem>();

  for (const item of items) {
    const key = `${item.category}|${item.startLine}|${item.endLine}|${item.symbolId ?? ""}|${item.id}`;
    if (!byKey.has(key)) {
      byKey.set(key, item);
    }
  }

  return [...byKey.values()].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    if (a.startLine !== b.startLine) {
      return a.startLine - b.startLine;
    }
    if (a.endLine !== b.endLine) {
      return a.endLine - b.endLine;
    }
    const catDiff = a.category.localeCompare(b.category);
    if (catDiff !== 0) {
      return catDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

function lineCoveredByAnyRange(
  startLine: number,
  endLine: number,
  ranges: readonly { start: number; end: number }[],
): boolean {
  for (const range of ranges) {
    if (startLine >= range.start && endLine <= range.end) {
      return true;
    }
  }
  return false;
}

/**
 * Scores every symbol and the file itself using `@ata/shared`'s log-damped Risk Score
 * math and runs all V1 deterministic advisory rules (`untested-error-path`,
 * `partial-branch`, `zero-coverage-export`, `uncovered-diff-line`, and
 * `surviving-mutant`).
 */
export function rankAndAdviseFile(input: AdvisoryEngineInput): RankedFileResult {
  const filePath = normalizePath(input.relativePath);
  const commits90d = Math.max(0, Math.trunc(input.gitChurn90d ?? 0));
  const changedLinesInDiff = uniqueSortedLines(input.changedLinesInDiff ?? []);
  const changedLineSet = new Set(changedLinesInDiff);
  const inCurrentDiff = changedLinesInDiff.length > 0;
  const linkedTestFiles = [...new Set(input.linkedTestFiles ?? [])].sort();
  const executedLines = uniqueSortedLines(input.executedLines);
  const uncoveredLines = uniqueSortedLines(input.uncoveredLines);
  const fileTotalLines =
    input.totalLines !== undefined
      ? Math.max(0, Math.trunc(input.totalLines))
      : executedLines.length + uncoveredLines.length;
  const fileIsAutoPropertyDto = input.isAutoPropertyDto === true;

  const allBranches = collectBranches(input);
  const normalizedBranches = allBranches.map(toNormalizedBranchSpan);
  const fileTotalBranches =
    input.totalBranches !== undefined
      ? Math.max(0, Math.trunc(input.totalBranches))
      : normalizedBranches.reduce((sum, b) => sum + b.totalArms, 0);
  const fileCoveredBranches =
    input.coveredBranches !== undefined
      ? Math.max(0, Math.trunc(input.coveredBranches))
      : normalizedBranches.reduce((sum, b) => sum + b.coveredArms, 0);

  const activeMutants = collectActiveMutants(input);
  const mutantCountBySymbolId = new Map<string, number>();
  for (const entry of activeMutants) {
    if (entry.symbol !== undefined) {
      mutantCountBySymbolId.set(
        entry.symbol.id,
        (mutantCountBySymbolId.get(entry.symbol.id) ?? 0) + 1,
      );
    }
  }

  // Build scored SymbolRecord entries for each symbol.
  const symbolRecords: SymbolRecord[] = [];
  const symbolRiskById = new Map<string, number>();
  const zeroCovSymbolIds = new Set<string>();
  const dtoSymbolIds = new Set<string>();

  for (const sym of input.symbols) {
    const isDto = isAutoPropertySymbol(sym, fileIsAutoPropertyDto);
    if (isDto) {
      dtoSymbolIds.add(sym.id);
    }

    const coveredLineCount =
      sym.coveredLineNumbers !== undefined
        ? uniqueSortedLines(sym.coveredLineNumbers).length
        : countLinesField(sym.coveredLines);
    const uncoveredLineCount =
      sym.uncoveredLineNumbers !== undefined
        ? uniqueSortedLines(sym.uncoveredLineNumbers).length
        : countLinesField(sym.uncoveredLines);
    const totalLineCount =
      sym.totalLines !== undefined
        ? Math.max(0, Math.trunc(sym.totalLines))
        : coveredLineCount + uncoveredLineCount;

    const symBranches = allBranches.filter((b) => b.line >= sym.startLine && b.line <= sym.endLine);
    const totalBranches =
      sym.totalBranches !== undefined
        ? Math.max(0, Math.trunc(sym.totalBranches))
        : symBranches.reduce((sum, b) => sum + b.totalArms, 0);
    const coveredBranches =
      sym.coveredBranches !== undefined
        ? Math.max(0, Math.trunc(sym.coveredBranches))
        : symBranches.reduce((sum, b) => sum + b.coveredArms, 0);
    const uncoveredBranches =
      sym.uncoveredBranches !== undefined
        ? Math.max(0, Math.trunc(sym.uncoveredBranches))
        : Math.max(0, totalBranches - coveredBranches);

    const mutantArrayCount = mutantCountBySymbolId.get(sym.id) ?? 0;
    const numericMutantCount =
      typeof sym.survivingMutants === "number" ? Math.max(0, Math.trunc(sym.survivingMutants)) : 0;
    const survivingMutantsCount = Math.max(mutantArrayCount, numericMutantCount);

    const isZeroCovPub = isZeroCoveragePublicSymbol(
      sym,
      fileIsAutoPropertyDto,
      executedLines.length === 0,
      coveredLineCount,
      uncoveredLineCount,
      totalLineCount,
    );
    if (isZeroCovPub) {
      zeroCovSymbolIds.add(sym.id);
    }

    const { riskScore, riskBreakdown } = isDto
      ? computeSymbolRisk({
          uncoveredLines: 0,
          uncoveredBranches: 0,
          survivingMutants: 0,
          cyclomaticComplexity: sym.cyclomaticComplexity,
          commits90d,
          inCurrentDiff,
          visibility: sym.visibility,
          isZeroCoveragePublic: false,
        })
      : computeSymbolRisk({
          uncoveredLines: uncoveredLineCount,
          uncoveredBranches,
          survivingMutants: survivingMutantsCount,
          cyclomaticComplexity: sym.cyclomaticComplexity,
          commits90d,
          inCurrentDiff,
          visibility: sym.visibility,
          isZeroCoveragePublic: isZeroCovPub,
        });

    symbolRiskById.set(sym.id, riskScore);

    const record: SymbolRecord = {
      id: sym.id,
      name: sym.name,
      kind: sym.kind,
      visibility: sym.visibility,
      isExported: sym.isExported,
      isEndpoint: sym.isEndpoint ?? (sym.kind === "endpoint" || sym.kind === "route-handler"),
      startLine: sym.startLine,
      endLine: Math.max(sym.startLine, sym.endLine),
      parameters: [...(sym.parameters ?? [])],
      cyclomaticComplexity: sym.cyclomaticComplexity,
      coveredLines: coveredLineCount,
      uncoveredLines: uncoveredLineCount,
      totalLines: totalLineCount,
      coveredBranches,
      uncoveredBranches,
      totalBranches,
      survivingMutants: survivingMutantsCount,
      riskScore,
      riskBreakdown,
    };

    if (sym.route !== undefined) {
      record.route = sym.route;
    }
    if (sym.parentName !== undefined) {
      record.parentName = sym.parentName;
    }

    symbolRecords.push(record);
  }

  symbolRecords.sort(
    (a, b) =>
      b.riskScore - a.riskScore || a.startLine - b.startLine || a.name.localeCompare(b.name),
  );

  // Skip emitting advisories on pure auto-property DTO files.
  const allSymbolsAreDto =
    input.symbols.length > 0 && input.symbols.every((sym) => dtoSymbolIds.has(sym.id));
  const rawAdvisories: AdvisoryItem[] = [];

  if (!fileIsAutoPropertyDto && !allSymbolsAreDto) {
    // Rule 3 — zero-coverage-export (also tracked so dead branches inside don't duplicate).
    for (const sym of input.symbols) {
      if (zeroCovSymbolIds.has(sym.id)) {
        rawAdvisories.push(
          buildZeroCoverageExportAdvisory(
            filePath,
            sym,
            linkedTestFiles,
            symbolRiskById.get(sym.id),
          ),
        );
      }
    }

    // Rule 1 — untested-error-path (skip items inside DTOs or zero-coverage exports).
    const uncoveredErrorPaths = collectUncoveredErrorPaths(input);
    for (const { errorPath, symbol } of uncoveredErrorPaths) {
      if (
        symbol !== undefined &&
        (dtoSymbolIds.has(symbol.id) || zeroCovSymbolIds.has(symbol.id))
      ) {
        continue;
      }
      rawAdvisories.push(
        buildErrorPathAdvisory(
          filePath,
          errorPath,
          symbol,
          linkedTestFiles,
          symbol !== undefined ? symbolRiskById.get(symbol.id) : undefined,
        ),
      );
    }

    // Rule 2 — partial-branch (and track partial branches overlapping diff for Rule 4).
    const partialBranchesInDiff: Array<{
      branch: AdvisoryBranchInput;
      symbol: AdvisorySymbolInput | undefined;
      missedSummary: string;
    }> = [];

    for (const branch of allBranches) {
      const isPartial =
        branch.isPartial ||
        (branch.coveredArms > 0 && branch.coveredArms < branch.totalArms && branch.totalArms > 0);
      if (!isPartial) {
        continue;
      }

      const endLine = Math.max(branch.line, branch.endLine ?? branch.line);
      const enclosing = findEnclosingSymbol(input.symbols, branch.line, endLine);
      if (
        enclosing !== undefined &&
        (dtoSymbolIds.has(enclosing.id) || zeroCovSymbolIds.has(enclosing.id))
      ) {
        continue;
      }

      const inDiff = rangeOverlapsDiff(branch.line, endLine, changedLineSet);
      const missedSummary =
        branch.missedSummary ?? branch.missedDescription ?? buildFallbackBranchSummary(branch);

      rawAdvisories.push(
        buildPartialBranchAdvisory(
          filePath,
          branch,
          enclosing,
          linkedTestFiles,
          inDiff,
          enclosing !== undefined ? symbolRiskById.get(enclosing.id) : undefined,
        ),
      );

      if (inDiff) {
        partialBranchesInDiff.push({ branch, symbol: enclosing, missedSummary });
      }
    }

    // Rule 4 — uncovered-diff-line (contiguous uncovered line ranges + uncovered-diff partial branches).
    if (inCurrentDiff) {
      const uncoveredInDiff = uncoveredLines.filter((line) => changedLineSet.has(line));
      const uncoveredRanges = groupContiguousLines(uncoveredInDiff);

      for (const range of uncoveredRanges) {
        const enclosing = findEnclosingSymbol(input.symbols, range.start, range.end);
        if (enclosing !== undefined && dtoSymbolIds.has(enclosing.id)) {
          continue;
        }
        rawAdvisories.push(
          buildUncoveredDiffLineAdvisory(
            filePath,
            range.start,
            range.end,
            enclosing,
            linkedTestFiles,
            "uncovered-lines",
            undefined,
            enclosing !== undefined ? symbolRiskById.get(enclosing.id) : undefined,
          ),
        );
      }

      for (const { branch, symbol, missedSummary } of partialBranchesInDiff) {
        const endLine = Math.max(branch.line, branch.endLine ?? branch.line);
        // Avoid duplicating an uncovered-diff-line already covering this exact span.
        if (lineCoveredByAnyRange(branch.line, endLine, uncoveredRanges)) {
          continue;
        }
        rawAdvisories.push(
          buildUncoveredDiffLineAdvisory(
            filePath,
            branch.line,
            endLine,
            symbol,
            linkedTestFiles,
            "partial-branch",
            missedSummary,
            symbol !== undefined ? symbolRiskById.get(symbol.id) : undefined,
          ),
        );
      }
    }

    // Rule 5 — surviving-mutant (T17 integration hook).
    for (const { mutant, symbol } of activeMutants) {
      if (symbol !== undefined && dtoSymbolIds.has(symbol.id)) {
        continue;
      }
      rawAdvisories.push(
        buildSurvivingMutantAdvisory(
          filePath,
          mutant,
          symbol,
          linkedTestFiles,
          symbol !== undefined ? symbolRiskById.get(symbol.id) : undefined,
        ),
      );
    }
  }

  const advisories = deduplicateAndSortAdvisories(rawAdvisories);
  const fileRiskScore = computeFileRisk(symbolRecords.map((sym) => sym.riskScore));
  const topAdvisoryCategory = advisories[0]?.category;

  const result: RankedFileResult = {
    path: filePath,
    ecosystem: input.ecosystem,
    commits90d,
    inCurrentDiff,
    changedLinesInDiff,
    isCoverageStale: input.isCoverageStale ?? false,
    coveredLines: executedLines,
    uncoveredLines,
    totalLines: fileTotalLines,
    lineCoveragePct: clampPct(input.lineCoveragePct),
    totalBranches: fileTotalBranches,
    coveredBranches: fileCoveredBranches,
    branchCoveragePct: clampPct(input.branchCoveragePct),
    branches: normalizedBranches,
    symbols: symbolRecords,
    linkedTestFiles,
    survivingMutants: activeMutants.map((entry) => entry.mutant),
    advisories,
    riskScore: fileRiskScore,
    excluded: input.excluded ?? false,
  };

  if (input.sourceRebasedFrom !== undefined) {
    result.sourceRebasedFrom = input.sourceRebasedFrom;
  }
  if (input.coverageReportPath !== undefined) {
    result.coverageReportPath = input.coverageReportPath;
  }
  if (input.sourceMtimeMs !== undefined) {
    result.sourceMtimeMs = input.sourceMtimeMs;
  }
  if (input.reportMtimeMs !== undefined) {
    result.reportMtimeMs = input.reportMtimeMs;
  }
  if (input.lineHits !== undefined) {
    result.lineHits = { ...input.lineHits };
  }
  if (topAdvisoryCategory !== undefined) {
    result.topAdvisoryCategory = topAdvisoryCategory;
  }
  if (input.exclusionReason !== undefined) {
    result.exclusionReason = input.exclusionReason;
  }

  return result;
}

/**
 * Ranks and advises a batch of files across one or more ecosystems.
 * Files are sorted by `riskScore` descending (tie-broken by POSIX `path` ascending),
 * and a flat `rankedSymbols` view is provided sorted by `riskScore` descending.
 */
export function rankAndAdviseFiles(
  inputs: readonly AdvisoryEngineInput[],
  options: AdvisoryEngineOptions = {},
): AdvisoryEngineResult {
  const includeExcluded = options.includeExcluded ?? false;

  const files = inputs
    .map((input) => rankAndAdviseFile(input))
    .filter((file) => includeExcluded || !file.excluded)
    .sort((a, b) => b.riskScore - a.riskScore || a.path.localeCompare(b.path));

  const dtoSymbolKeys = new Set<string>();
  for (const input of inputs) {
    const filePath = normalizePath(input.relativePath);
    for (const sym of input.symbols) {
      if (isAutoPropertySymbol(sym, input.isAutoPropertyDto === true)) {
        dtoSymbolKeys.add(`${filePath}::${sym.id}`);
      }
    }
  }

  const rankedSymbols: RankedSymbolEntry[] = [];
  const allAdvisories: AdvisoryItem[] = [];

  for (const file of files) {
    allAdvisories.push(...file.advisories);
    for (const sym of file.symbols) {
      const symAdvisories = file.advisories.filter((adv) => adv.symbolId === sym.id);
      rankedSymbols.push({
        ...sym,
        filePath: file.path,
        ecosystem: file.ecosystem,
        isAutoPropertyDto: dtoSymbolKeys.has(`${file.path}::${sym.id}`),
        advisories: symAdvisories,
      });
    }
  }

  rankedSymbols.sort(
    (a, b) =>
      b.riskScore - a.riskScore ||
      a.filePath.localeCompare(b.filePath) ||
      a.startLine - b.startLine ||
      a.name.localeCompare(b.name),
  );

  allAdvisories.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    const pathDiff = a.filePath.localeCompare(b.filePath);
    if (pathDiff !== 0) {
      return pathDiff;
    }
    if (a.startLine !== b.startLine) {
      return a.startLine - b.startLine;
    }
    return a.id.localeCompare(b.id);
  });

  return {
    files,
    rankedSymbols,
    advisories: allAdvisories,
  };
}
