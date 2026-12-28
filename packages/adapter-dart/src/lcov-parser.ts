import { normalizeCoveragePath } from "@ata/core";
import {
  calculateDartCoveragePct,
  type DartLcovParseOptions,
  type ParsedDartBranchHit,
  type ParsedDartCoverageReport,
  type ParsedDartFileCoverage,
  type ParsedDartFunctionHit,
} from "./types.js";

interface LcovBranchEntry {
  branchIndex: number;
  hits: number;
}

interface LcovRecordBuilder {
  sf: string;
  lineHits: Record<number, number>;
  functions: Map<string, ParsedDartFunctionHit>;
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

function computeLineStats(lineHits: Readonly<Record<number, number>>): {
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineCoveragePct: number;
} {
  const coveredLines: number[] = [];
  const uncoveredLines: number[] = [];
  const sortedLines = Object.keys(lineHits)
    .map((key) => Number.parseInt(key, 10))
    .filter((line) => Number.isFinite(line) && line > 0)
    .sort((a, b) => a - b);

  for (const line of sortedLines) {
    if ((lineHits[line] ?? 0) > 0) {
      coveredLines.push(line);
    } else {
      uncoveredLines.push(line);
    }
  }

  const totalLines = coveredLines.length + uncoveredLines.length;
  return {
    coveredLines,
    uncoveredLines,
    totalLines,
    lineCoveragePct: calculateDartCoveragePct(coveredLines.length, totalLines),
  };
}

function buildMissedDescription(hits: readonly number[]): string | undefined {
  const total = hits.length;
  if (total === 0) {
    return undefined;
  }
  const missedCount = hits.filter((h) => h === 0).length;
  if (missedCount === 0) {
    return undefined;
  }
  const coveredCount = total - missedCount;
  if (total === 2 && coveredCount === 1) {
    return (hits[1] ?? 0) === 0
      ? "1/2 branch arms executed (false/else arm missed)"
      : "1/2 branch arms executed (true/if arm missed)";
  }
  return `${coveredCount}/${total} branch arms executed`;
}

function finalizeRecord(
  builder: LcovRecordBuilder,
  options: DartLcovParseOptions,
  unmatchedPaths: string[],
): ParsedDartFileCoverage | null {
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

  const branches: ParsedDartBranchHit[] = [];
  const grouped = [...builder.branches.values()].sort((a, b) =>
    a.line !== b.line ? a.line - b.line : a.block - b.block,
  );

  let totalBranches = 0;
  let coveredBranches = 0;
  for (const group of grouped) {
    group.entries.sort((a, b) => a.branchIndex - b.branchIndex);
    const hits = group.entries.map((entry) => entry.hits);
    const totalArms = hits.length;
    const coveredArms = hits.filter((count) => count > 0).length;
    totalBranches += totalArms;
    coveredBranches += coveredArms;
    const missedDescription = buildMissedDescription(hits);
    branches.push({
      id: `${resolvedPath}:b:${group.line}:${group.block}`,
      line: group.line,
      kind: "other",
      branchIndex: group.block,
      hits,
      totalArms,
      coveredArms,
      isPartial: coveredArms > 0 && coveredArms < totalArms,
      ...(missedDescription !== undefined ? { missedDescription } : {}),
    });
  }

  const hasBranchRecords = totalBranches > 0;
  const functions = [...builder.functions.values()].sort((a, b) =>
    a.line !== b.line ? a.line - b.line : a.name.localeCompare(b.name),
  );
  const lineStats = computeLineStats(builder.lineHits);

  return {
    path: resolvedPath,
    rawPath,
    wasRebased,
    lineHits: builder.lineHits,
    ...lineStats,
    branches,
    totalBranches,
    coveredBranches,
    branchCoveragePct: hasBranchRecords
      ? calculateDartCoveragePct(coveredBranches, totalBranches)
      : 0,
    functions,
    hasBranchRecords,
    ...(options.reportPath !== undefined ? { reportPath: options.reportPath } : {}),
  };
}

function summarizeReport(files: readonly ParsedDartFileCoverage[]): {
  totalLines: number;
  coveredLines: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchCoveragePct: number;
  hasBranchRecords: boolean;
} {
  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;
  let hasBranchRecords = false;

  for (const file of files) {
    totalLines += file.totalLines;
    coveredLines += file.coveredLines.length;
    totalBranches += file.totalBranches;
    coveredBranches += file.coveredBranches;
    if (file.hasBranchRecords) {
      hasBranchRecords = true;
    }
  }

  return {
    totalLines,
    coveredLines,
    lineCoveragePct: calculateDartCoveragePct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchCoveragePct: hasBranchRecords
      ? calculateDartCoveragePct(coveredBranches, totalBranches)
      : 0,
    hasBranchRecords,
  };
}

/**
 * Parses a Flutter/Dart `lcov.info` coverage report.
 * Handles line-only reports (no `BRDA:` records) gracefully while still parsing
 * `BRDA:` branch records when present.
 */
export function parseDartLcov(
  content: string,
  options: DartLcovParseOptions = {},
): ParsedDartCoverageReport {
  const warnings: string[] = [];
  const unmatchedPaths: string[] = [];
  const files: ParsedDartFileCoverage[] = [];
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
    const trimmed = (lines[lineIdx] ?? "").trim();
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
        current.functions.set(name, {
          id: name,
          name,
          line: startLine,
          ...(endLine !== undefined ? { endLine } : {}),
          hits: current.functions.get(name)?.hits ?? 0,
        });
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
          current.functions.set(name, { id: name, name, line: 1, hits });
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

  flush();
  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: "lcov",
    ecosystem: "flutter-dart",
    ...(options.reportPath !== undefined ? { reportPath: options.reportPath } : {}),
    files,
    ...summarizeReport(files),
    unmatchedPaths,
    warnings,
  };
}

/**
 * Merges multiple parsed Dart LCOV reports (e.g. from Melos / multi-package workspaces),
 * taking the max hit count per line and preferring files with `BRDA:` branch data.
 */
export function aggregateDartLcovReports(
  reports: readonly ParsedDartCoverageReport[],
): ParsedDartCoverageReport {
  const byPath = new Map<string, ParsedDartFileCoverage>();
  const unmatchedPaths = new Set<string>();
  const warnings: string[] = [];

  for (const report of reports) {
    warnings.push(...report.warnings);
    for (const p of report.unmatchedPaths) {
      unmatchedPaths.add(p);
    }

    for (const file of report.files) {
      const existing = byPath.get(file.path);
      if (existing === undefined) {
        byPath.set(file.path, {
          ...file,
          lineHits: { ...file.lineHits },
          coveredLines: [...file.coveredLines],
          uncoveredLines: [...file.uncoveredLines],
          branches: [...file.branches],
          functions: [...file.functions],
        });
        continue;
      }

      const mergedHits: Record<number, number> = { ...existing.lineHits };
      for (const [lineKey, hits] of Object.entries(file.lineHits)) {
        const lineNum = Number.parseInt(lineKey, 10);
        if (!Number.isFinite(lineNum)) {
          continue;
        }
        const prev = mergedHits[lineNum];
        if (prev === undefined || hits > prev) {
          mergedHits[lineNum] = hits;
        }
      }
      const lineStats = computeLineStats(mergedHits);

      const branches =
        file.branches.length > existing.branches.length
          ? [...file.branches]
          : [...existing.branches];
      let totalBranches = 0;
      let coveredBranches = 0;
      for (const branch of branches) {
        totalBranches += branch.totalArms;
        coveredBranches += branch.coveredArms;
      }
      const hasBranchRecords = totalBranches > 0;

      const fnMap = new Map<string, ParsedDartFunctionHit>();
      for (const fn of [...existing.functions, ...file.functions]) {
        const prev = fnMap.get(fn.name);
        if (prev === undefined) {
          fnMap.set(fn.name, { ...fn });
        } else {
          prev.hits = Math.max(prev.hits, fn.hits);
        }
      }

      byPath.set(file.path, {
        ...existing,
        lineHits: mergedHits,
        ...lineStats,
        branches,
        totalBranches,
        coveredBranches,
        branchCoveragePct: hasBranchRecords
          ? calculateDartCoveragePct(coveredBranches, totalBranches)
          : 0,
        functions: [...fnMap.values()].sort((a, b) =>
          a.line !== b.line ? a.line - b.line : a.name.localeCompare(b.name),
        ),
        hasBranchRecords,
        reportPath: existing.reportPath ?? file.reportPath,
      });
    }
  }

  const files = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  return {
    format: "lcov",
    ecosystem: "flutter-dart",
    ...(reports.length === 1 && reports[0]?.reportPath !== undefined
      ? { reportPath: reports[0].reportPath }
      : {}),
    files,
    ...summarizeReport(files),
    unmatchedPaths: [...unmatchedPaths],
    warnings,
  };
}
