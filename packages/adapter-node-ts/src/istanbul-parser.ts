import { normalizeCoveragePath } from "@ata/core";
import {
  buildMissedBranchSummary,
  type CoverageParseOptions,
  calculateCoveragePct,
  computeBranchStats,
  computeFunctionStats,
  computeLineStats,
  type ParsedBranchHit,
  type ParsedBranchKind,
  type ParsedCoverageReport,
  type ParsedFileCoverage,
  type ParsedFunctionHit,
  type ParsedLocationSpan,
  type ParsedStatementHit,
  summarizeParsedFiles,
} from "./types.js";

interface IstanbulPosition {
  line?: number | null;
  column?: number | null;
}

interface IstanbulRange {
  start?: IstanbulPosition | null;
  end?: IstanbulPosition | null;
}

interface IstanbulFnEntry {
  name?: string;
  decl?: IstanbulRange;
  loc?: IstanbulRange;
  line?: number;
}

interface IstanbulBranchEntry {
  loc?: IstanbulRange;
  type?: string;
  locations?: IstanbulRange[];
  line?: number;
}

interface IstanbulFileEntry {
  path?: string;
  statementMap?: Record<string, IstanbulRange>;
  fnMap?: Record<string, IstanbulFnEntry>;
  branchMap?: Record<string, IstanbulBranchEntry>;
  s?: Record<string, number>;
  f?: Record<string, number>;
  b?: Record<string, number[]>;
}

function isValidLine(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isValidColumn(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function normalizeSpan(range?: IstanbulRange | null): ParsedLocationSpan | null {
  if (range === null || range === undefined) {
    return null;
  }
  const startLine = range.start?.line;
  if (!isValidLine(startLine)) {
    return null;
  }

  const span: ParsedLocationSpan = { startLine };
  if (isValidColumn(range.start?.column)) {
    span.startColumn = range.start.column;
  }
  if (isValidLine(range.end?.line)) {
    span.endLine = range.end.line;
  }
  if (isValidColumn(range.end?.column)) {
    span.endColumn = range.end.column;
  }
  return span;
}

function mapIstanbulBranchKind(rawType: string | undefined): ParsedBranchKind {
  switch (rawType) {
    case "if":
      return "if";
    case "cond-expr":
      return "ternary";
    case "binary-expr":
      return "logical";
    case "default-arg":
      return "default-arg";
    case "switch":
      return "switch";
    default:
      return "other";
  }
}

function compareNumericKeys(a: string, b: string): number {
  const numA = Number.parseInt(a, 10);
  const numB = Number.parseInt(b, 10);
  if (Number.isFinite(numA) && Number.isFinite(numB) && numA !== numB) {
    return numA - numB;
  }
  return a.localeCompare(b);
}

function parseStatementsAndLines(entry: IstanbulFileEntry): {
  statements: ParsedStatementHit[];
  lineHits: Record<number, number>;
} {
  const statementMap = entry.statementMap ?? {};
  const statementCounts = entry.s ?? {};
  const statements: ParsedStatementHit[] = [];
  const lineHits: Record<number, number> = {};

  const ids = Object.keys(statementMap).sort(compareNumericKeys);
  for (const id of ids) {
    const range = statementMap[id];
    const span = normalizeSpan(range);
    const hits = Math.max(0, Number(statementCounts[id] ?? 0));
    if (span === null) {
      continue;
    }

    const stmt: ParsedStatementHit = {
      id,
      line: span.startLine,
      hits,
    };
    if (span.startColumn !== undefined) {
      stmt.column = span.startColumn;
    }
    if (span.endLine !== undefined) {
      stmt.endLine = span.endLine;
    }
    if (span.endColumn !== undefined) {
      stmt.endColumn = span.endColumn;
    }
    statements.push(stmt);

    // Match istanbul-lib-coverage's getLineCoverage semantics: max hit count per start line.
    const existing = lineHits[span.startLine];
    if (existing === undefined || hits > existing) {
      lineHits[span.startLine] = hits;
    }
  }

  return { statements, lineHits };
}

function parseFunctions(entry: IstanbulFileEntry): ParsedFunctionHit[] {
  const fnMap = entry.fnMap ?? {};
  const fnCounts = entry.f ?? {};
  const functions: ParsedFunctionHit[] = [];

  const ids = Object.keys(fnMap).sort(compareNumericKeys);
  for (const id of ids) {
    const fnEntry = fnMap[id];
    if (fnEntry === undefined) {
      continue;
    }

    const declSpan = normalizeSpan(fnEntry.decl);
    const locSpan = normalizeSpan(fnEntry.loc);
    const line = declSpan?.startLine ?? locSpan?.startLine ?? fnEntry.line;
    if (!isValidLine(line)) {
      continue;
    }

    const hits = Math.max(0, Number(fnCounts[id] ?? 0));
    const parsed: ParsedFunctionHit = {
      id,
      name: fnEntry.name ?? `(anonymous_${id})`,
      line,
      hits,
    };

    const column = declSpan?.startColumn ?? locSpan?.startColumn;
    const endLine = locSpan?.endLine ?? declSpan?.endLine;
    const endColumn = locSpan?.endColumn ?? declSpan?.endColumn;

    if (column !== undefined) {
      parsed.column = column;
    }
    if (endLine !== undefined) {
      parsed.endLine = endLine;
    }
    if (endColumn !== undefined) {
      parsed.endColumn = endColumn;
    }

    functions.push(parsed);
  }

  return functions;
}

function parseBranches(entry: IstanbulFileEntry, filePath: string): ParsedBranchHit[] {
  const branchMap = entry.branchMap ?? {};
  const branchCounts = entry.b ?? {};
  const branches: ParsedBranchHit[] = [];

  const ids = Object.keys(branchMap).sort(compareNumericKeys);
  for (const id of ids) {
    const branchEntry = branchMap[id];
    if (branchEntry === undefined) {
      continue;
    }

    const rawHits = branchCounts[id] ?? [];
    const hits = rawHits.map((count) => Math.max(0, Number(count ?? 0)));
    const armLocations = (branchEntry.locations ?? []).map((loc) => normalizeSpan(loc));
    const mainSpan = normalizeSpan(branchEntry.loc);

    const firstValidArm = armLocations.find((loc): loc is ParsedLocationSpan => loc !== null);
    const line = mainSpan?.startLine ?? branchEntry.line ?? firstValidArm?.startLine;
    if (!isValidLine(line)) {
      continue;
    }

    const rawType = branchEntry.type;
    const kind = mapIstanbulBranchKind(rawType);
    const totalPaths = hits.length;
    const coveredPaths = hits.filter((count) => count > 0).length;
    const isPartial = coveredPaths > 0 && coveredPaths < totalPaths;
    const parsedIndex = Number.parseInt(id, 10);

    const parsed: ParsedBranchHit = {
      id: `${filePath}:b:${id}`,
      line,
      kind,
      hits,
      totalPaths,
      coveredPaths,
      isPartial,
    };

    if (rawType !== undefined) {
      parsed.rawType = rawType;
    }
    if (Number.isInteger(parsedIndex) && parsedIndex >= 0) {
      parsed.branchIndex = parsedIndex;
    }
    if (mainSpan?.startColumn !== undefined) {
      parsed.column = mainSpan.startColumn;
    }
    if (mainSpan?.endLine !== undefined) {
      parsed.endLine = mainSpan.endLine;
    }
    if (mainSpan?.endColumn !== undefined) {
      parsed.endColumn = mainSpan.endColumn;
    }
    if (armLocations.length > 0) {
      parsed.armLocations = armLocations;
    }

    const missedSummary = buildMissedBranchSummary(kind, hits);
    if (missedSummary !== undefined) {
      parsed.missedSummary = missedSummary;
    }

    branches.push(parsed);
  }

  return branches;
}

/**
 * Parses an Istanbul JSON (`coverage-final.json`) payload into a {@link ParsedCoverageReport}.
 * Preserves statement/line hit maps, `fnMap`, and `branchMap` + `b` arrays with exact
 * start/end line and column spans.
 */
export function parseIstanbulJson(
  input: string | Record<string, unknown>,
  options: CoverageParseOptions = {},
): ParsedCoverageReport {
  const warnings: string[] = [];
  const unmatchedPaths: string[] = [];
  const unmatchedStrategy = options.unmatchedStrategy ?? "skip";

  let rawData: unknown;
  if (typeof input === "string") {
    try {
      rawData = JSON.parse(input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid Istanbul JSON payload: ${message}`);
    }
  } else {
    rawData = input;
  }

  if (rawData === null || typeof rawData !== "object" || Array.isArray(rawData)) {
    throw new Error(
      "Invalid Istanbul JSON payload: expected a top-level object keyed by file path",
    );
  }

  const files: ParsedFileCoverage[] = [];
  const entries = Object.entries(rawData as Record<string, unknown>);

  for (const [key, value] of entries) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      warnings.push(`Skipped non-object Istanbul entry for key "${key}"`);
      continue;
    }

    const entry = value as IstanbulFileEntry;
    const rawPath = typeof entry.path === "string" && entry.path.length > 0 ? entry.path : key;
    const normalizedPath = normalizeCoveragePath(rawPath);

    let resolvedPath = normalizedPath;
    let wasRebased = false;

    if (options.pathRebaser !== undefined) {
      const rebased = options.pathRebaser.rebase(rawPath);
      if (rebased === null) {
        unmatchedPaths.push(rawPath);
        if (unmatchedStrategy === "skip") {
          continue;
        }
      } else {
        resolvedPath = rebased;
        wasRebased = rebased !== normalizedPath;
      }
    }

    const { statements, lineHits } = parseStatementsAndLines(entry);
    const functions = parseFunctions(entry);
    const branches = parseBranches(entry, resolvedPath);

    const lineStats = computeLineStats(lineHits);
    const branchStats = computeBranchStats(branches);
    const functionStats = computeFunctionStats(functions);

    const totalStatements = statements.length;
    const coveredStatements = statements.filter((s) => s.hits > 0).length;

    files.push({
      path: resolvedPath,
      rawPath,
      wasRebased,
      format: "istanbul-json",
      lineHits,
      ...lineStats,
      branches,
      ...branchStats,
      functions,
      ...functionStats,
      statements,
      totalStatements,
      coveredStatements,
      statementCoveragePct: calculateCoveragePct(coveredStatements, totalStatements),
    });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: "istanbul-json",
    ecosystem: "node-ts",
    reportPath: options.reportPath,
    files,
    summary: summarizeParsedFiles(files),
    unmatchedPaths,
    warnings,
  };
}
