import { normalizeCoveragePath } from "@ata/core";
import {
  buildMissedBranchSummary,
  type CoverageParseOptions,
  computeBranchStats,
  computeFunctionStats,
  computeLineStats,
  type ParsedBranchHit,
  type ParsedCoverageReport,
  type ParsedFileCoverage,
  type ParsedFunctionHit,
  summarizeParsedFiles,
} from "./types.js";

interface LcovBranchEntry {
  branchIndex: number;
  hits: number;
}

interface LcovRecordBuilder {
  sf: string;
  lineHits: Record<number, number>;
  functions: Map<string, ParsedFunctionHit>;
  branches: Map<string, { line: number; block: number; entries: LcovBranchEntry[] }>;
}

function createRecordBuilder(sf: string): LcovRecordBuilder {
  return {
    sf,
    lineHits: {},
    functions: new Map(),
    branches: new Map(),
  };
}

function parseNonNegativeInt(raw: string | undefined): number | null {
  if (raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "-") {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

function finalizeRecord(
  builder: LcovRecordBuilder,
  options: CoverageParseOptions,
  unmatchedPaths: string[],
): ParsedFileCoverage | null {
  const rawPath = builder.sf;
  const normalizedPath = normalizeCoveragePath(rawPath);
  const unmatchedStrategy = options.unmatchedStrategy ?? "skip";

  let resolvedPath = normalizedPath;
  let wasRebased = false;

  if (options.pathRebaser !== undefined) {
    const rebased = options.pathRebaser.rebase(rawPath);
    if (rebased === null) {
      unmatchedPaths.push(rawPath);
      if (unmatchedStrategy === "skip") {
        return null;
      }
    } else {
      resolvedPath = rebased;
      wasRebased = rebased !== normalizedPath;
    }
  }

  const branches: ParsedBranchHit[] = [];
  const groupedBranches = [...builder.branches.values()].sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return a.block - b.block;
  });

  for (const group of groupedBranches) {
    group.entries.sort((a, b) => a.branchIndex - b.branchIndex);
    const hits = group.entries.map((entry) => entry.hits);
    const totalPaths = hits.length;
    const coveredPaths = hits.filter((count) => count > 0).length;
    const isPartial = coveredPaths > 0 && coveredPaths < totalPaths;

    const branch: ParsedBranchHit = {
      id: `${resolvedPath}:b:${group.line}:${group.block}`,
      line: group.line,
      kind: "other",
      rawType: "lcov-brda",
      branchIndex: group.block,
      hits,
      totalPaths,
      coveredPaths,
      isPartial,
    };

    const missedSummary = buildMissedBranchSummary("other", hits);
    if (missedSummary !== undefined) {
      branch.missedSummary = missedSummary;
    }

    branches.push(branch);
  }

  const functions = [...builder.functions.values()].sort((a, b) => {
    if (a.line !== b.line) {
      return a.line - b.line;
    }
    return a.name.localeCompare(b.name);
  });

  const lineStats = computeLineStats(builder.lineHits);
  const branchStats = computeBranchStats(branches);
  const functionStats = computeFunctionStats(functions);

  return {
    path: resolvedPath,
    rawPath,
    wasRebased,
    format: "lcov",
    lineHits: builder.lineHits,
    ...lineStats,
    branches,
    ...branchStats,
    functions,
    ...functionStats,
  };
}

/**
 * Parses an LCOV (`lcov.info`) report into a {@link ParsedCoverageReport}.
 * Supports `SF`, `DA`, `LF`, `LH`, `BRDA`, `BRF`, `BRH`, `FN`, `FNDA`, and `end_of_record`.
 */
export function parseLcov(
  content: string,
  options: CoverageParseOptions = {},
): ParsedCoverageReport {
  const warnings: string[] = [];
  const unmatchedPaths: string[] = [];
  const files: ParsedFileCoverage[] = [];

  let current: LcovRecordBuilder | null = null;

  const flush = (): void => {
    if (current === null) {
      return;
    }
    const finalized = finalizeRecord(current, options, unmatchedPaths);
    if (finalized !== null) {
      files.push(finalized);
    }
    current = null;
  };

  const lines = content.split(/\r?\n/);

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const rawLine = lines[lineIdx];
    if (rawLine === undefined) {
      continue;
    }
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }

    if (trimmed === "end_of_record") {
      flush();
      continue;
    }

    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) {
      warnings.push(`Ignored malformed LCOV directive on line ${lineIdx + 1}: "${trimmed}"`);
      continue;
    }

    const directive = trimmed.slice(0, colonIdx);
    const value = trimmed.slice(colonIdx + 1);

    if (directive === "TN") {
      continue;
    }

    if (directive === "SF") {
      if (current !== null) {
        flush();
      }
      const sf = value.trim();
      if (sf.length === 0) {
        warnings.push(`Ignored empty SF record on line ${lineIdx + 1}`);
        continue;
      }
      current = createRecordBuilder(sf);
      continue;
    }

    if (current === null) {
      continue;
    }

    switch (directive) {
      case "DA": {
        const parts = value.split(",");
        const lineNum = parseNonNegativeInt(parts[0]);
        const hits = parseNonNegativeInt(parts[1]);
        if (lineNum === null || lineNum === 0 || hits === null) {
          warnings.push(`Ignored malformed DA entry on line ${lineIdx + 1}: "${trimmed}"`);
          break;
        }
        const existing = current.lineHits[lineNum];
        if (existing === undefined || hits > existing) {
          current.lineHits[lineNum] = hits;
        }
        break;
      }

      case "FN": {
        const parts = value.split(",");
        const startLine = parseNonNegativeInt(parts[0]);
        if (startLine === null || startLine === 0 || parts.length < 2) {
          warnings.push(`Ignored malformed FN entry on line ${lineIdx + 1}: "${trimmed}"`);
          break;
        }
        // Support both `FN:<line>,<name>` and `FN:<startLine>,<endLine>,<name>`.
        let endLine: number | undefined;
        let name: string;
        if (parts.length >= 3) {
          const maybeEnd = parseNonNegativeInt(parts[1]);
          if (maybeEnd !== null && maybeEnd > 0) {
            endLine = maybeEnd;
            name = parts.slice(2).join(",").trim();
          } else {
            name = parts.slice(1).join(",").trim();
          }
        } else {
          name = (parts[1] ?? "").trim();
        }
        if (name.length === 0) {
          name = `(anonymous_${startLine})`;
        }
        const fn: ParsedFunctionHit = {
          id: name,
          name,
          line: startLine,
          hits: current.functions.get(name)?.hits ?? 0,
        };
        if (endLine !== undefined) {
          fn.endLine = endLine;
        }
        current.functions.set(name, fn);
        break;
      }

      case "FNDA": {
        const commaIdx = value.indexOf(",");
        if (commaIdx === -1) {
          warnings.push(`Ignored malformed FNDA entry on line ${lineIdx + 1}: "${trimmed}"`);
          break;
        }
        const hits = parseNonNegativeInt(value.slice(0, commaIdx));
        const name = value.slice(commaIdx + 1).trim();
        if (hits === null || name.length === 0) {
          warnings.push(`Ignored malformed FNDA entry on line ${lineIdx + 1}: "${trimmed}"`);
          break;
        }
        const existing = current.functions.get(name);
        if (existing !== undefined) {
          existing.hits = Math.max(existing.hits, hits);
        } else {
          current.functions.set(name, {
            id: name,
            name,
            line: 1,
            hits,
          });
        }
        break;
      }

      case "BRDA": {
        const parts = value.split(",");
        if (parts.length < 4) {
          warnings.push(`Ignored malformed BRDA entry on line ${lineIdx + 1}: "${trimmed}"`);
          break;
        }
        const lineNum = parseNonNegativeInt(parts[0]);
        const block = parseNonNegativeInt(parts[1]);
        const branchIndex = parseNonNegativeInt(parts[2]);
        const rawTaken = parts[3]?.trim();
        const taken = rawTaken === "-" ? 0 : parseNonNegativeInt(rawTaken);
        if (
          lineNum === null ||
          lineNum === 0 ||
          block === null ||
          branchIndex === null ||
          taken === null
        ) {
          warnings.push(`Ignored malformed BRDA entry on line ${lineIdx + 1}: "${trimmed}"`);
          break;
        }
        const groupKey = `${lineNum}:${block}`;
        let group = current.branches.get(groupKey);
        if (group === undefined) {
          group = { line: lineNum, block, entries: [] };
          current.branches.set(groupKey, group);
        }
        group.entries.push({ branchIndex, hits: taken });
        break;
      }

      // Summary directives are recomputed from per-line / per-branch / per-function records.
      case "LF":
      case "LH":
      case "BRF":
      case "BRH":
      case "FNF":
      case "FNH":
        break;

      default:
        break;
    }
  }

  // Handle LCOV files missing a trailing `end_of_record`.
  flush();

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: "lcov",
    ecosystem: "node-ts",
    reportPath: options.reportPath,
    files,
    summary: summarizeParsedFiles(files),
    unmatchedPaths,
    warnings,
  };
}
