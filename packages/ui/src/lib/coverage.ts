import type {
  BranchSpan,
  CoverageReportFormat,
  Ecosystem,
  FileAnalysisRecord,
  SurvivingMutant,
  WorkspaceAnalysis,
} from "@ata/shared";

export type LineCoverageStatus = "covered" | "uncovered" | "partial-branch" | "neutral";

export interface PartialBranchInfo {
  branch: BranchSpan;
  missedSummary: string;
}

export interface LineCoverageAnnotation {
  lineNumber: number;
  status: LineCoverageStatus;
  hitCount: number | null;
  partialBranches: PartialBranchInfo[];
  uncoveredBranches: BranchSpan[];
  survivingMutants: SurvivingMutant[];
  inCurrentDiff: boolean;
}

export interface GapTarget {
  lineNumber: number;
  endLineNumber: number;
  kind: "partial-branch" | "uncovered-block" | "surviving-mutant";
  label: string;
}

/**
 * Formats a concise inline label for a surviving mutant pill or tooltip.
 */
export function formatMutantInlineLabel(mutant: SurvivingMutant): string {
  if (mutant.original && mutant.replacement) {
    return `${mutant.original} -> ${mutant.replacement}`;
  }
  if (mutant.description && mutant.description.trim().length > 0) {
    return `${mutant.mutatorName}: ${mutant.description.trim()}`;
  }
  return `Mutant survived: ${mutant.mutatorName}`;
}

/**
 * Formats a concise label for one or more surviving mutants occupying the same line.
 */
function formatMutantGapLabel(mutants: readonly SurvivingMutant[]): string {
  const first = mutants[0];
  if (!first) {
    return "Surviving mutant";
  }
  let base: string;
  if (first.original && first.replacement) {
    base = `Surviving mutant: ${first.original} -> ${first.replacement}`;
  } else if (first.description && first.description.trim().length > 0) {
    base = `Surviving mutant (${first.mutatorName}): ${first.description.trim()}`;
  } else {
    base = `Surviving mutant: ${first.mutatorName}`;
  }
  return mutants.length > 1 ? `${base} (+${mutants.length - 1} more)` : base;
}

export interface HighRiskKpi {
  count: number;
  unitLabel: string;
}

export function formatEcosystemLabel(ecosystem: Ecosystem): string {
  switch (ecosystem) {
    case "node-ts":
      return "Node/TS";
    case "dotnet":
      return ".NET";
    case "flutter-dart":
      return "Flutter/Dart";
  }
}

export function formatReportFormatLabel(format: CoverageReportFormat): string {
  switch (format) {
    case "istanbul-json":
      return "Istanbul JSON";
    case "lcov":
      return "LCOV";
    case "cobertura-xml":
      return "Cobertura XML";
    case "coverlet-json":
      return "Coverlet JSON";
  }
}

export function formatReportTimestamp(iso: string | undefined): string {
  if (!iso) {
    return "Unknown";
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return "Unknown";
  }
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) {
    return "0.0%";
  }
  return `${value.toFixed(1)}%`;
}

export function formatScore(value: number): string {
  if (!Number.isFinite(value)) {
    return "0.0";
  }
  return value.toFixed(1);
}

export function getUncoveredBranchCount(file: FileAnalysisRecord): number {
  return Math.max(0, file.totalBranches - file.coveredBranches);
}

/**
 * Formats a concise human-readable summary explaining which path(s) of a branch were missed.
 */
export function formatBranchMissedSummary(branch: BranchSpan): string {
  if (branch.missedDescription && branch.missedDescription.trim().length > 0) {
    return branch.missedDescription.trim();
  }
  const base = `${branch.coveredArms}/${branch.totalArms} paths executed`;
  if (branch.totalArms === 2 && branch.coveredArms === 1 && branch.hits.length === 2) {
    const firstHit = branch.hits[0] ?? 0;
    const secondHit = branch.hits[1] ?? 0;
    if (firstHit > 0 && secondHit === 0) {
      return `${base} (false/else path missed)`;
    }
    if (firstHit === 0 && secondHit > 0) {
      return `${base} (true/if path missed)`;
    }
  }
  return base;
}

/**
 * Builds per-line gutter coverage states combining line hit counts, partial/uncovered branches,
 * diff highlights, and surviving mutants.
 */
export function buildLineCoverageMap(
  file: FileAnalysisRecord,
  lineCount: number,
): Map<number, LineCoverageAnnotation> {
  const coveredSet = new Set(file.coveredLines);
  const uncoveredSet = new Set(file.uncoveredLines);
  const diffSet = new Set(file.changedLinesInDiff);

  const partialByLine = new Map<number, PartialBranchInfo[]>();
  const uncoveredBranchesByLine = new Map<number, BranchSpan[]>();
  for (const branch of file.branches) {
    if (branch.isPartial || (branch.coveredArms > 0 && branch.coveredArms < branch.totalArms)) {
      const list = partialByLine.get(branch.line) ?? [];
      list.push({
        branch,
        missedSummary: formatBranchMissedSummary(branch),
      });
      partialByLine.set(branch.line, list);
    } else if (branch.coveredArms === 0 && branch.totalArms > 0) {
      const list = uncoveredBranchesByLine.get(branch.line) ?? [];
      list.push(branch);
      uncoveredBranchesByLine.set(branch.line, list);
    }
  }

  const mutantsByLine = new Map<number, SurvivingMutant[]>();
  for (const mutant of file.survivingMutants) {
    if (mutant.status === "Survived" || mutant.status === "NoCoverage") {
      const list = mutantsByLine.get(mutant.startLine) ?? [];
      list.push(mutant);
      mutantsByLine.set(mutant.startLine, list);
    }
  }

  const result = new Map<number, LineCoverageAnnotation>();
  for (let lineNumber = 1; lineNumber <= lineCount; lineNumber += 1) {
    const partialBranches = partialByLine.get(lineNumber) ?? [];
    const uncoveredBranches = uncoveredBranchesByLine.get(lineNumber) ?? [];
    const survivingMutants = mutantsByLine.get(lineNumber) ?? [];
    const rawHits = file.lineHits?.[String(lineNumber)];
    const hitCount = typeof rawHits === "number" ? rawHits : null;

    let status: LineCoverageStatus = "neutral";
    if (partialBranches.length > 0) {
      status = "partial-branch";
    } else if (uncoveredSet.has(lineNumber)) {
      status = "uncovered";
    } else if (coveredSet.has(lineNumber)) {
      status = "covered";
    } else if (hitCount !== null) {
      status = hitCount > 0 ? "covered" : "uncovered";
    }

    result.set(lineNumber, {
      lineNumber,
      status,
      hitCount,
      partialBranches,
      uncoveredBranches,
      survivingMutants,
      inCurrentDiff: diffSet.has(lineNumber),
    });
  }

  return result;
}

/**
 * Computes ordered navigation targets for `j` / `k` gap jumping.
 * Contiguous uncovered lines are grouped into a single block so navigation feels snappy.
 */
export function computeGapTargets(
  annotations: ReadonlyMap<number, LineCoverageAnnotation>,
  lineCount: number,
): GapTarget[] {
  const targets: GapTarget[] = [];
  let line = 1;

  while (line <= lineCount) {
    const info = annotations.get(line);
    if (!info) {
      line += 1;
      continue;
    }

    if (info.status === "uncovered") {
      const start = line;
      let end = line;
      while (end + 1 <= lineCount && annotations.get(end + 1)?.status === "uncovered") {
        end += 1;
      }
      targets.push({
        lineNumber: start,
        endLineNumber: end,
        kind: "uncovered-block",
        label:
          start === end
            ? `Uncovered line ${start}`
            : `Uncovered lines ${start}–${end} (${end - start + 1})`,
      });
      line = end + 1;
      continue;
    }

    if (info.survivingMutants.length > 0) {
      const endLineNumber = Math.min(
        lineCount,
        Math.max(line, ...info.survivingMutants.map((m) => m.endLine)),
      );
      targets.push({
        lineNumber: line,
        endLineNumber,
        kind: "surviving-mutant",
        label: formatMutantGapLabel(info.survivingMutants),
      });
      line += 1;
      continue;
    }

    if (info.status === "partial-branch") {
      const firstPartial = info.partialBranches[0];
      targets.push({
        lineNumber: line,
        endLineNumber: line,
        kind: "partial-branch",
        label: firstPartial ? firstPartial.missedSummary : "Partial branch",
      });
      line += 1;
      continue;
    }

    line += 1;
  }

  return targets;
}

/**
 * Returns whether a file qualifies as high-risk for filtering and KPI drill-down.
 */
export function isHighRiskFile(file: FileAnalysisRecord): boolean {
  if (file.riskScore >= 10 || file.symbols.some((symbol) => symbol.riskScore >= 10)) {
    return true;
  }
  if (file.symbols.length === 0) {
    const hasUncoveredBranches = getUncoveredBranchCount(file) > 0;
    return (hasUncoveredBranches && file.branchCoveragePct < 75) || file.lineCoveragePct < 60;
  }
  return false;
}

/**
 * Computes the High-Risk Items KPI cleanly across both Phase 1 (file-level coverage)
 * and Phase 2 (symbol-level Risk Score) analyses.
 */
export function computeHighRiskKpi(analysis: WorkspaceAnalysis): HighRiskKpi {
  if (analysis.summary.highRiskSymbolCount > 0) {
    return {
      count: analysis.summary.highRiskSymbolCount,
      unitLabel: "symbols scored ≥ 10",
    };
  }

  const highGapFiles = analysis.files.filter((file) => {
    const hasUncoveredBranches = getUncoveredBranchCount(file) > 0;
    return (
      file.riskScore >= 10 ||
      (hasUncoveredBranches && file.branchCoveragePct < 75) ||
      file.lineCoveragePct < 60
    );
  }).length;

  return {
    count: highGapFiles,
    unitLabel: highGapFiles === 1 ? "file with high gaps" : "files with high gaps",
  };
}

export function formatRelativeMtime(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) {
    return "unknown time";
  }
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function getCoverageTone(pct: number): "good" | "warn" | "bad" {
  if (pct >= 80) {
    return "good";
  }
  if (pct >= 60) {
    return "warn";
  }
  return "bad";
}

export function splitPathDirAndName(filePath: string): { dir: string; name: string } {
  const normalized = filePath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash === -1) {
    return { dir: "", name: normalized };
  }
  return {
    dir: normalized.slice(0, lastSlash + 1),
    name: normalized.slice(lastSlash + 1),
  };
}
