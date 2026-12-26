import type {
  AdvisoryCategory,
  AdvisoryItem,
  AdvisorySeverity,
  FileAnalysisRecord,
  RiskBreakdown,
  SymbolRecord,
} from "@ata/shared";

export interface AdvisoryCategoryMeta {
  category: AdvisoryCategory;
  label: string;
  shortLabel: string;
  priority: number;
  pillClass: string;
  dotClass: string;
}

export const ADVISORY_CATEGORY_ORDER: readonly AdvisoryCategory[] = [
  "surviving-mutant",
  "untested-error-path",
  "zero-coverage-export",
  "uncovered-diff-line",
  "partial-branch",
  "untested-branch",
  "boundary-risk",
];

const ADVISORY_CATEGORY_META: Record<AdvisoryCategory, AdvisoryCategoryMeta> = {
  "surviving-mutant": {
    category: "surviving-mutant",
    label: "Surviving Mutants",
    shortLabel: "surviving-mutant",
    priority: 0,
    pillClass: "border-rose-500/45 bg-rose-500/15 text-rose-200",
    dotClass: "bg-rose-400",
  },
  "untested-error-path": {
    category: "untested-error-path",
    label: "Untested Error Paths",
    shortLabel: "untested-error-path",
    priority: 1,
    pillClass: "border-rose-500/40 bg-rose-500/12 text-rose-200",
    dotClass: "bg-rose-400",
  },
  "zero-coverage-export": {
    category: "zero-coverage-export",
    label: "Zero-Coverage Exports",
    shortLabel: "zero-coverage-export",
    priority: 2,
    pillClass: "border-orange-500/40 bg-orange-500/12 text-orange-200",
    dotClass: "bg-orange-400",
  },
  "uncovered-diff-line": {
    category: "uncovered-diff-line",
    label: "Uncovered Diff Lines",
    shortLabel: "uncovered-diff-line",
    priority: 3,
    pillClass: "border-sky-500/40 bg-sky-500/12 text-sky-200",
    dotClass: "bg-sky-400",
  },
  "partial-branch": {
    category: "partial-branch",
    label: "Partial Branches",
    shortLabel: "partial-branch",
    priority: 4,
    pillClass: "border-amber-500/40 bg-amber-500/12 text-amber-200",
    dotClass: "bg-amber-400",
  },
  "untested-branch": {
    category: "untested-branch",
    label: "Untested Branches",
    shortLabel: "untested-branch",
    priority: 5,
    pillClass: "border-amber-500/35 bg-amber-500/10 text-amber-200",
    dotClass: "bg-amber-300",
  },
  "boundary-risk": {
    category: "boundary-risk",
    label: "Boundary Risks",
    shortLabel: "boundary-risk",
    priority: 6,
    pillClass: "border-violet-500/40 bg-violet-500/12 text-violet-200",
    dotClass: "bg-violet-400",
  },
};

export const ADVISORY_SEVERITY_ORDER: Record<AdvisorySeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const ADVISORY_SEVERITY_CLASS: Record<AdvisorySeverity, string> = {
  critical: "border-rose-500/50 bg-rose-500/20 text-rose-100",
  high: "border-orange-500/45 bg-orange-500/15 text-orange-200",
  medium: "border-amber-500/40 bg-amber-500/12 text-amber-200",
  low: "border-slate-600/60 bg-slate-800/70 text-slate-300",
};

export interface AdvisoryGroup {
  meta: AdvisoryCategoryMeta;
  items: AdvisoryItem[];
}

export interface FileRiskSummary {
  riskScore: number;
  sourceSymbol: SymbolRecord | null;
  breakdown: RiskBreakdown | null;
  maxComplexity: number | null;
  topCategory: AdvisoryCategory | null;
}

export function getAdvisoryCategoryMeta(category: AdvisoryCategory): AdvisoryCategoryMeta {
  return ADVISORY_CATEGORY_META[category];
}

export function getSeverityPillClass(severity: AdvisorySeverity): string {
  return ADVISORY_SEVERITY_CLASS[severity];
}

export function formatRiskFactor(value: number): string {
  if (!Number.isFinite(value)) {
    return "0.00";
  }
  return value.toFixed(2);
}

export function formatLineRange(startLine: number, endLine: number): string {
  if (endLine > startLine) {
    return `L${startLine}–${endLine}`;
  }
  return `L${startLine}`;
}

/**
 * Returns the highest-risk symbol in a file (tie-breaking deterministically by startLine then name).
 */
export function getHighestRiskSymbol(symbols: readonly SymbolRecord[]): SymbolRecord | null {
  if (symbols.length === 0) {
    return null;
  }
  let best = symbols[0] ?? null;
  for (let i = 1; i < symbols.length; i += 1) {
    const candidate = symbols[i];
    if (!candidate || !best) {
      continue;
    }
    if (candidate.riskScore > best.riskScore) {
      best = candidate;
    } else if (candidate.riskScore === best.riskScore) {
      if (candidate.cyclomaticComplexity > best.cyclomaticComplexity) {
        best = candidate;
      } else if (
        candidate.cyclomaticComplexity === best.cyclomaticComplexity &&
        candidate.startLine < best.startLine
      ) {
        best = candidate;
      }
    }
  }
  return best;
}

/**
 * Returns the maximum cyclomatic complexity across all extracted symbols in a file.
 */
export function getFileMaxComplexity(file: FileAnalysisRecord): number | null {
  if (file.symbols.length === 0) {
    return null;
  }
  let max = 0;
  for (const symbol of file.symbols) {
    if (symbol.cyclomaticComplexity > max) {
      max = symbol.cyclomaticComplexity;
    }
  }
  return max;
}

/**
 * Resolves the top advisory category for a file, preferring `file.topAdvisoryCategory`
 * and falling back to the highest-severity / highest-priority advisory present.
 */
export function getTopAdvisoryCategory(file: FileAnalysisRecord): AdvisoryCategory | null {
  if (file.topAdvisoryCategory) {
    return file.topAdvisoryCategory;
  }
  if (file.advisories.length === 0) {
    return null;
  }
  const sorted = [...file.advisories].sort((a, b) => {
    const sevDiff = ADVISORY_SEVERITY_ORDER[a.severity] - ADVISORY_SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    return (
      ADVISORY_CATEGORY_META[a.category].priority - ADVISORY_CATEGORY_META[b.category].priority
    );
  });
  return sorted[0]?.category ?? null;
}

export function getFileRiskSummary(file: FileAnalysisRecord): FileRiskSummary {
  const sourceSymbol = getHighestRiskSymbol(file.symbols);
  return {
    riskScore: file.riskScore,
    sourceSymbol,
    breakdown: sourceSymbol?.riskBreakdown ?? null,
    maxComplexity: getFileMaxComplexity(file),
    topCategory: getTopAdvisoryCategory(file),
  };
}

/**
 * Groups advisories by category in triage priority order.
 * Within each group, advisories are sorted by severity (critical → low) then startLine ascending.
 */
export function groupAdvisoriesByCategory(advisories: readonly AdvisoryItem[]): AdvisoryGroup[] {
  const byCategory = new Map<AdvisoryCategory, AdvisoryItem[]>();

  for (const advisory of advisories) {
    const list = byCategory.get(advisory.category) ?? [];
    list.push(advisory);
    byCategory.set(advisory.category, list);
  }

  const groups: AdvisoryGroup[] = [];
  for (const category of ADVISORY_CATEGORY_ORDER) {
    const items = byCategory.get(category);
    if (!items || items.length === 0) {
      continue;
    }
    const sortedItems = [...items].sort((a, b) => {
      const sevDiff = ADVISORY_SEVERITY_ORDER[a.severity] - ADVISORY_SEVERITY_ORDER[b.severity];
      if (sevDiff !== 0) {
        return sevDiff;
      }
      if (a.startLine !== b.startLine) {
        return a.startLine - b.startLine;
      }
      return a.title.localeCompare(b.title);
    });
    groups.push({
      meta: ADVISORY_CATEGORY_META[category],
      items: sortedItems,
    });
  }

  return groups;
}

export function getRiskScoreBadgeClass(score: number): string {
  if (score >= 15) {
    return "border-rose-500/45 bg-rose-500/15 text-rose-200";
  }
  if (score >= 5) {
    return "border-amber-500/40 bg-amber-500/12 text-amber-200";
  }
  if (score > 0) {
    return "border-sky-500/35 bg-sky-500/12 text-sky-200";
  }
  return "border-slate-700/60 bg-slate-800/40 text-slate-400";
}

export function computeRiskBreakdownProduct(breakdown: RiskBreakdown): number {
  return (
    breakdown.gapFactor *
    breakdown.complexityFactor *
    breakdown.churnWeight *
    breakdown.visibilityWeight
  );
}

/**
 * Deterministic comparator for Risk Score sorting with ascending path tie-break.
 */
export function compareByRiskThenPath(
  a: Pick<FileAnalysisRecord, "riskScore" | "path">,
  b: Pick<FileAnalysisRecord, "riskScore" | "path">,
): number {
  if (a.riskScore !== b.riskScore) {
    return b.riskScore - a.riskScore;
  }
  return a.path.localeCompare(b.path);
}
