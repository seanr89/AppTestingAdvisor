import type { AdvisoryCategory, Ecosystem, FileAnalysisRecord, SymbolRecord } from "@ata/shared";
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  GitCommitHorizontal,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  formatEcosystemLabel,
  formatPercent,
  getUncoveredBranchCount,
  isHighRiskFile,
  splitPathDirAndName,
} from "../lib/coverage";
import {
  ADVISORY_CATEGORY_ORDER,
  getAdvisoryCategoryMeta,
  getFileMaxComplexity,
  getHighestRiskSymbol,
  getTopAdvisoryCategory,
} from "../lib/risk";
import { CoverageBar, coverageTextClass, EcosystemBadge } from "./Badges";
import { RiskBreakdownPopover } from "./RiskBreakdownPopover";

export type EcosystemFilter = "all" | Ecosystem;

export type CoverageGapFilter =
  "all" | "has-gaps" | "zero-cov" | "uncovered-branches" | "high-risk";

export interface PriorityQueueFilterState {
  ecosystem: EcosystemFilter;
  search: string;
  staleOnly: boolean;
  advisoryCategory: AdvisoryCategory | "all";
  gapFilter: CoverageGapFilter;
}

export const DEFAULT_PRIORITY_QUEUE_FILTERS: PriorityQueueFilterState = {
  ecosystem: "all",
  search: "",
  staleOnly: false,
  advisoryCategory: "all",
  gapFilter: "all",
};

export function hasActivePriorityQueueFilters(filters: PriorityQueueFilterState): boolean {
  return (
    filters.ecosystem !== "all" ||
    filters.search.trim().length > 0 ||
    filters.staleOnly ||
    filters.advisoryCategory !== "all" ||
    filters.gapFilter !== "all"
  );
}

export interface PriorityQueueRow extends FileAnalysisRecord {
  uncoveredBranches: number;
  maxComplexity: number | null;
  topCategory: AdvisoryCategory | null;
  highestRiskSymbol: SymbolRecord | null;
}

export interface PriorityQueueProps {
  files: readonly FileAnalysisRecord[];
  ecosystems: readonly Ecosystem[];
  selectedFilePath: string | null;
  diffOnly?: boolean;
  filters?: PriorityQueueFilterState;
  onFiltersChange?: (next: PriorityQueueFilterState) => void;
  onSelectFile: (filePath: string) => void;
}

function fileHasGaps(file: FileAnalysisRecord): boolean {
  return (
    file.uncoveredLines.length > 0 ||
    getUncoveredBranchCount(file) > 0 ||
    file.survivingMutants.length > 0 ||
    file.advisories.length > 0 ||
    file.riskScore > 0
  );
}

function fileMatchesAdvisoryCategory(
  file: FileAnalysisRecord,
  category: AdvisoryCategory,
): boolean {
  return (
    file.topAdvisoryCategory === category ||
    file.advisories.some((advisory) => advisory.category === category)
  );
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return Boolean(
    target.closest("button, a, input, textarea, select, [role='button'], tr[tabindex]"),
  );
}

export function filterPriorityQueueRows(
  files: readonly FileAnalysisRecord[],
  options: {
    ecosystem: EcosystemFilter;
    search: string;
    staleOnly?: boolean;
    advisoryCategory?: AdvisoryCategory | "all";
    gapFilter?: CoverageGapFilter;
  },
): PriorityQueueRow[] {
  const query = options.search.trim().toLowerCase();
  const advisoryCategory = options.advisoryCategory ?? "all";
  const gapFilter = options.gapFilter ?? "all";

  return files
    .filter((file) => {
      if (options.ecosystem !== "all" && file.ecosystem !== options.ecosystem) {
        return false;
      }
      if (options.staleOnly && !file.isCoverageStale) {
        return false;
      }
      if (advisoryCategory !== "all" && !fileMatchesAdvisoryCategory(file, advisoryCategory)) {
        return false;
      }
      if (gapFilter === "has-gaps" && !fileHasGaps(file)) {
        return false;
      }
      if (gapFilter === "zero-cov" && file.lineCoveragePct !== 0) {
        return false;
      }
      if (gapFilter === "uncovered-branches" && getUncoveredBranchCount(file) === 0) {
        return false;
      }
      if (gapFilter === "high-risk" && !isHighRiskFile(file)) {
        return false;
      }
      if (query.length > 0) {
        const matchesPath = file.path.toLowerCase().includes(query);
        const matchesSymbol = file.symbols.some((symbol) =>
          symbol.name.toLowerCase().includes(query),
        );
        if (!matchesPath && !matchesSymbol) {
          return false;
        }
      }
      return true;
    })
    .map((file) => ({
      ...file,
      uncoveredBranches: getUncoveredBranchCount(file),
      maxComplexity: getFileMaxComplexity(file),
      topCategory: getTopAdvisoryCategory(file),
      highestRiskSymbol: getHighestRiskSymbol(file.symbols),
    }));
}

function SortIcon({ direction }: { direction: false | "asc" | "desc" }) {
  if (direction === "asc") {
    return <ArrowUp className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />;
  }
  if (direction === "desc") {
    return <ArrowDown className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />;
  }
  return <ArrowUpDown className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />;
}

export function PriorityQueue({
  files,
  ecosystems,
  selectedFilePath,
  diffOnly = false,
  filters,
  onFiltersChange,
  onSelectFile,
}: PriorityQueueProps) {
  const [internalFilters, setInternalFilters] = useState<PriorityQueueFilterState>(
    DEFAULT_PRIORITY_QUEUE_FILTERS,
  );
  const activeFilters = filters ?? internalFilters;
  const activeFiltersRef = useRef<PriorityQueueFilterState>(activeFilters);
  activeFiltersRef.current = activeFilters;

  const updateFilters = useCallback(
    (patch: Partial<PriorityQueueFilterState>) => {
      const next: PriorityQueueFilterState = {
        ...activeFiltersRef.current,
        ...patch,
      };
      if (onFiltersChange) {
        onFiltersChange(next);
      } else {
        setInternalFilters(next);
      }
    },
    [onFiltersChange],
  );

  const resetFilters = useCallback(() => {
    if (onFiltersChange) {
      onFiltersChange(DEFAULT_PRIORITY_QUEUE_FILTERS);
    } else {
      setInternalFilters(DEFAULT_PRIORITY_QUEUE_FILTERS);
    }
  }, [onFiltersChange]);

  const categorySelectId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const [activeRowIndex, setActiveRowIndex] = useState(-1);

  const staleCount = useMemo(() => files.filter((file) => file.isCoverageStale).length, [files]);
  const hasGapsCount = useMemo(() => files.filter((file) => fileHasGaps(file)).length, [files]);
  const zeroCovCount = useMemo(
    () => files.filter((file) => file.lineCoveragePct === 0).length,
    [files],
  );
  const uncoveredBranchesCount = useMemo(
    () => files.filter((file) => getUncoveredBranchCount(file) > 0).length,
    [files],
  );
  const highRiskCount = useMemo(() => files.filter((file) => isHighRiskFile(file)).length, [files]);

  const categoryOptions = useMemo(() => {
    const counts = new Map<AdvisoryCategory, number>();
    for (const file of files) {
      const seen = new Set<AdvisoryCategory>();
      if (file.topAdvisoryCategory) {
        seen.add(file.topAdvisoryCategory);
      }
      for (const advisory of file.advisories) {
        seen.add(advisory.category);
      }
      for (const category of seen) {
        counts.set(category, (counts.get(category) ?? 0) + 1);
      }
    }
    return ADVISORY_CATEGORY_ORDER.filter(
      (category) => (counts.get(category) ?? 0) > 0 || activeFilters.advisoryCategory === category,
    ).map((category) => ({
      category,
      meta: getAdvisoryCategoryMeta(category),
      count: counts.get(category) ?? 0,
    }));
  }, [activeFilters.advisoryCategory, files]);

  // Always sort by riskScore descending by default, tie-breaking deterministically by path ascending.
  const [sorting, setSorting] = useState<SortingState>([
    { id: "riskScore", desc: true },
    { id: "path", desc: false },
  ]);

  const handleSortingChange = useCallback(
    (updater: SortingState | ((prev: SortingState) => SortingState)) => {
      setSorting((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (next.length === 1 && next[0]?.id === "riskScore") {
          return [next[0], { id: "path", desc: false }];
        }
        return next;
      });
    },
    [],
  );

  const rows = useMemo(
    () =>
      filterPriorityQueueRows(files, {
        ecosystem: activeFilters.ecosystem,
        search: activeFilters.search,
        staleOnly: activeFilters.staleOnly,
        advisoryCategory: activeFilters.advisoryCategory,
        gapFilter: activeFilters.gapFilter,
      }),
    [
      files,
      activeFilters.ecosystem,
      activeFilters.search,
      activeFilters.staleOnly,
      activeFilters.advisoryCategory,
      activeFilters.gapFilter,
    ],
  );

  const columns = useMemo<ColumnDef<PriorityQueueRow>[]>(
    () => [
      {
        accessorKey: "path",
        header: "File Path",
        cell: ({ row }) => {
          const file = row.original;
          const { dir, name } = splitPathDirAndName(file.path);
          return (
            <div className="flex min-w-0 items-center gap-2">
              <div className="min-w-0 truncate font-mono text-xs" title={file.path}>
                {dir ? <span className="text-slate-500">{dir}</span> : null}
                <span className="font-medium text-slate-100">{name}</span>
              </div>
              {file.isCoverageStale ? (
                <span
                  data-testid="row-stale-badge"
                  title="Source file was modified after the coverage report was generated"
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/55 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-100"
                >
                  <AlertTriangle className="h-2.5 w-2.5 text-amber-400" aria-hidden="true" />
                  Stale
                </span>
              ) : null}
              {file.inCurrentDiff ? (
                <span
                  data-testid="row-diff-badge"
                  title="Modified in current Git diff"
                  className="inline-flex shrink-0 items-center rounded border border-sky-400/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-200"
                >
                  Diff
                </span>
              ) : null}
            </div>
          );
        },
      },
      {
        accessorKey: "ecosystem",
        header: "Ecosystem",
        cell: ({ getValue }) => <EcosystemBadge ecosystem={getValue<Ecosystem>()} />,
      },
      {
        accessorKey: "topCategory",
        header: "Top Advisory",
        sortUndefined: "last",
        sortingFn: (rowA, rowB) => {
          const catA = rowA.original.topCategory;
          const catB = rowB.original.topCategory;
          if (!catA && !catB) {
            return 0;
          }
          if (!catA) {
            return 1;
          }
          if (!catB) {
            return -1;
          }
          return getAdvisoryCategoryMeta(catA).priority - getAdvisoryCategoryMeta(catB).priority;
        },
        cell: ({ row }) => {
          const cat = row.original.topCategory;
          if (!cat) {
            return <span className="font-mono text-xs text-slate-500">—</span>;
          }
          const meta = getAdvisoryCategoryMeta(cat);
          return (
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium ${meta.pillClass}`}
              title={meta.label}
            >
              <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
              {meta.shortLabel}
            </span>
          );
        },
      },
      {
        accessorKey: "maxComplexity",
        header: "Max CC",
        sortUndefined: "last",
        cell: ({ row }) => {
          const cc = row.original.maxComplexity;
          if (cc === null) {
            return <span className="font-mono text-xs text-slate-500">—</span>;
          }
          const toneClass =
            cc >= 10
              ? "text-rose-300 font-semibold"
              : cc >= 6
                ? "text-amber-300 font-medium"
                : "text-slate-200";
          return (
            <span
              title={`Maximum cyclomatic complexity: ${cc}`}
              className={`font-mono text-xs ${toneClass}`}
            >
              {cc}
            </span>
          );
        },
      },
      {
        accessorKey: "lineCoveragePct",
        header: "Line Cov",
        sortDescFirst: false,
        cell: ({ row }) => {
          const pct = row.original.lineCoveragePct;
          return (
            <div className="flex items-center justify-end gap-2">
              <CoverageBar pct={pct} />
              <span className={`w-12 text-right font-mono text-xs ${coverageTextClass(pct)}`}>
                {formatPercent(pct)}
              </span>
            </div>
          );
        },
      },
      {
        accessorKey: "branchCoveragePct",
        header: "Branch Cov",
        sortDescFirst: false,
        cell: ({ row }) => {
          const pct = row.original.branchCoveragePct;
          if (row.original.totalBranches === 0) {
            return <span className="font-mono text-xs text-slate-500">—</span>;
          }
          return (
            <div className="flex items-center justify-end gap-2">
              <CoverageBar pct={pct} />
              <span className={`w-12 text-right font-mono text-xs ${coverageTextClass(pct)}`}>
                {formatPercent(pct)}
              </span>
            </div>
          );
        },
      },
      {
        accessorKey: "commits90d",
        header: "Churn (90d)",
        cell: ({ getValue }) => {
          const commits = getValue<number>();
          return (
            <span
              title={`${commits} git commit${commits === 1 ? "" : "s"} in the last 90 days`}
              className="inline-flex items-center justify-end gap-1 font-mono text-xs text-slate-300"
            >
              <GitCommitHorizontal className="h-3 w-3 text-slate-500" aria-hidden="true" />
              {commits}
            </span>
          );
        },
      },
      {
        accessorKey: "riskScore",
        header: "Risk Score",
        cell: ({ row }) => {
          const file = row.original;
          const topSym = file.highestRiskSymbol;
          const { name } = splitPathDirAndName(file.path);
          return (
            <div className="flex items-center justify-end gap-1.5">
              <RiskBreakdownPopover
                score={file.riskScore}
                breakdown={topSym?.riskBreakdown ?? null}
                subjectLabel={topSym ? topSym.name : name}
                subjectHint={topSym ? `Top-risk symbol in ${name}` : "File-level risk score"}
                ariaLabel={`Risk score ${file.riskScore.toFixed(1)} for ${name}. View factor breakdown.`}
              />
              <ChevronRight className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
            </div>
          );
        },
      },
    ],
    [],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: handleSortingChange,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const sortedRows = table.getRowModel().rows;
  const sortedRowsRef = useRef(sortedRows);
  sortedRowsRef.current = sortedRows;
  const activeRowIndexRef = useRef(activeRowIndex);
  activeRowIndexRef.current = activeRowIndex;

  useEffect(() => {
    setActiveRowIndex((prev) => {
      if (sortedRows.length === 0) {
        return -1;
      }
      if (prev >= sortedRows.length) {
        return sortedRows.length - 1;
      }
      return prev;
    });
  }, [sortedRows.length]);

  useEffect(() => {
    const scrollToRowAt = (index: number) => {
      const targetRow = sortedRowsRef.current[index];
      if (!targetRow) {
        return;
      }
      const el = rowRefs.current.get(targetRow.original.path);
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (isEditableElement(event.target)) {
        return;
      }
      if (document.querySelector('[role="dialog"]') !== null) {
        return;
      }

      if (event.key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      const currentRows = sortedRowsRef.current;
      if (currentRows.length === 0) {
        return;
      }

      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        setActiveRowIndex((prev) => {
          const next = prev < 0 ? 0 : Math.min(prev + 1, currentRows.length - 1);
          scrollToRowAt(next);
          return next;
        });
        return;
      }

      if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        setActiveRowIndex((prev) => {
          const next = prev < 0 ? currentRows.length - 1 : Math.max(prev - 1, 0);
          scrollToRowAt(next);
          return next;
        });
        return;
      }

      if (event.key === "Enter") {
        if (isInteractiveTarget(event.target)) {
          return;
        }
        const index = activeRowIndexRef.current;
        if (index >= 0 && index < currentRows.length) {
          const targetRow = currentRows[index];
          if (targetRow) {
            event.preventDefault();
            onSelectFile(targetRow.original.path);
          }
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onSelectFile]);

  const filterPills: { value: EcosystemFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: files.length },
    ...ecosystems.map((eco) => ({
      value: eco as EcosystemFilter,
      label: formatEcosystemLabel(eco),
      count: files.filter((file) => file.ecosystem === eco).length,
    })),
  ];

  const hasActiveFilters = hasActivePriorityQueueFilters(activeFilters);

  const isNumericColumn = (id: string) =>
    id === "maxComplexity" ||
    id === "lineCoveragePct" ||
    id === "branchCoveragePct" ||
    id === "commits90d" ||
    id === "riskScore";

  return (
    <section
      aria-label="Priority Queue"
      className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#1f2837] bg-[#111620]"
    >
      {/* Toolbar */}
      <div className="flex flex-col gap-2 border-b border-[#1f2837] px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-1 text-xs font-semibold tracking-wider text-slate-300 uppercase">
              Priority Queue
            </h2>
            {diffOnly ? (
              <span className="inline-flex items-center rounded-full border border-sky-400/45 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] font-medium text-sky-200">
                Git Diff Only
              </span>
            ) : null}
            <fieldset
              className="flex items-center gap-1 border-0 p-0"
              aria-label="Filter by ecosystem"
            >
              {filterPills.map((pill) => {
                const active = activeFilters.ecosystem === pill.value;
                return (
                  <button
                    key={pill.value}
                    type="button"
                    onClick={() => updateFilters({ ecosystem: pill.value })}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      active
                        ? "border-sky-400/50 bg-sky-500/15 text-sky-200"
                        : "border-[#263245] bg-[#0e131c] text-slate-400 hover:border-slate-500 hover:text-slate-200"
                    }`}
                  >
                    <span>{pill.label}</span>
                    <span className="font-mono text-[10px] opacity-75">{pill.count}</span>
                  </button>
                );
              })}
            </fieldset>

            {staleCount > 0 ? (
              <button
                type="button"
                onClick={() => updateFilters({ staleOnly: !activeFilters.staleOnly })}
                aria-pressed={activeFilters.staleOnly}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                  activeFilters.staleOnly
                    ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                    : "border-[#263245] bg-[#0e131c] text-slate-400 hover:border-amber-500/40 hover:text-amber-200"
                }`}
              >
                <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                Stale ({staleCount})
              </button>
            ) : null}
          </div>

          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="search"
              value={activeFilters.search}
              onChange={(event) => updateFilters({ search: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.currentTarget.blur();
                }
              }}
              placeholder="Filter path or symbol… (/)"
              aria-label="Filter files by path or symbol name"
              className="h-8 w-full rounded-md border border-[#2a364a] bg-[#0b0e14] pr-7 pl-8 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
            />
            {activeFilters.search ? (
              <button
                type="button"
                onClick={() => updateFilters({ search: "" })}
                aria-label="Clear search"
                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>

        {/* Secondary Filter Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <fieldset
              className="flex flex-wrap items-center gap-1 border-0 p-0"
              aria-label="Filter by coverage status"
            >
              <button
                type="button"
                onClick={() =>
                  updateFilters({
                    gapFilter: activeFilters.gapFilter === "has-gaps" ? "all" : "has-gaps",
                  })
                }
                aria-pressed={activeFilters.gapFilter === "has-gaps"}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  activeFilters.gapFilter === "has-gaps"
                    ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                    : "border-[#263245] bg-[#0e131c] text-slate-400 hover:border-slate-500 hover:text-slate-200"
                }`}
              >
                <span>Has Gaps</span>
                <span className="font-mono text-[10px] opacity-75">{hasGapsCount}</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  updateFilters({
                    gapFilter: activeFilters.gapFilter === "zero-cov" ? "all" : "zero-cov",
                  })
                }
                aria-pressed={activeFilters.gapFilter === "zero-cov"}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 ${
                  activeFilters.gapFilter === "zero-cov"
                    ? "border-rose-400/50 bg-rose-500/15 text-rose-200"
                    : "border-[#263245] bg-[#0e131c] text-slate-400 hover:border-slate-500 hover:text-slate-200"
                }`}
              >
                <span>Zero Cov</span>
                <span className="font-mono text-[10px] opacity-75">{zeroCovCount}</span>
              </button>
              {activeFilters.gapFilter === "uncovered-branches" ? (
                <button
                  type="button"
                  onClick={() => updateFilters({ gapFilter: "all" })}
                  aria-pressed={true}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-200 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <span>Uncovered Branches</span>
                  <span className="font-mono text-[10px] opacity-75">{uncoveredBranchesCount}</span>
                  <X className="h-3 w-3 opacity-80" aria-hidden="true" />
                </button>
              ) : null}
              {activeFilters.gapFilter === "high-risk" ? (
                <button
                  type="button"
                  onClick={() => updateFilters({ gapFilter: "all" })}
                  aria-pressed={true}
                  className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/50 bg-rose-500/15 px-2.5 py-0.5 text-xs font-medium text-rose-200 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
                >
                  <span>High-Risk</span>
                  <span className="font-mono text-[10px] opacity-75">{highRiskCount}</span>
                  <X className="h-3 w-3 opacity-80" aria-hidden="true" />
                </button>
              ) : null}
            </fieldset>

            {categoryOptions.length > 0 ? (
              <div className="flex items-center">
                <label htmlFor={categorySelectId} className="sr-only">
                  Filter by advisory category
                </label>
                <select
                  id={categorySelectId}
                  value={activeFilters.advisoryCategory}
                  onChange={(event) =>
                    updateFilters({
                      advisoryCategory: event.target.value as AdvisoryCategory | "all",
                    })
                  }
                  className="h-7 rounded-md border border-[#2a364a] bg-[#0b0e14] px-2 font-mono text-[11px] text-slate-200 focus:border-sky-400 focus:outline-none"
                >
                  <option value="all">All advisories</option>
                  {categoryOptions.map(({ category, meta, count }) => (
                    <option key={category} value={category}>
                      {meta.label} ({count})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
          </div>

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1 rounded-md border border-[#2a364a] bg-[#0e131c] px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-sky-400/50 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Reset Filters
            </button>
          ) : null}
        </div>
      </div>

      {/* Table */}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[980px] border-collapse text-left">
          <thead className="sticky top-0 z-10 border-b border-[#1f2837] bg-[#0e131c]">
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  const alignRight = isNumericColumn(header.id);
                  return (
                    <th
                      key={header.id}
                      scope="col"
                      aria-sort={
                        sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"
                      }
                      className={`px-3.5 py-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase ${
                        alignRight ? "text-right" : "text-left"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        className={`inline-flex items-center gap-1 transition hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                          alignRight ? "flex-row-reverse" : ""
                        }`}
                      >
                        <span>
                          {flexRender(header.column.columnDef.header, header.getContext())}
                        </span>
                        <SortIcon direction={sorted} />
                      </button>
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-[#1a2230]">
            {sortedRows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-4 py-12 text-center text-xs text-slate-400"
                >
                  <div className="flex flex-col items-center gap-3">
                    <span>
                      {diffOnly && files.length === 0
                        ? "No modified files detected in the current Git diff."
                        : "No files match the current filters."}
                    </span>
                    {hasActiveFilters ? (
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="inline-flex items-center gap-1 rounded-md border border-[#2a364a] bg-[#0e131c] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-sky-400/50 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Reset Filters
                      </button>
                    ) : null}
                  </div>
                </td>
              </tr>
            ) : (
              sortedRows.map((row, rowIndex) => {
                const file = row.original;
                const isSelected = file.path === selectedFilePath;
                const isActive = rowIndex === activeRowIndex;
                return (
                  <tr
                    key={row.id}
                    ref={(node) => {
                      if (node) {
                        rowRefs.current.set(file.path, node);
                      } else {
                        rowRefs.current.delete(file.path);
                      }
                    }}
                    tabIndex={0}
                    data-stale={file.isCoverageStale ? "true" : undefined}
                    data-active={isActive ? "true" : undefined}
                    onClick={() => {
                      setActiveRowIndex(rowIndex);
                      onSelectFile(file.path);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setActiveRowIndex(rowIndex);
                        onSelectFile(file.path);
                      }
                    }}
                    className={`cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 ${
                      file.isCoverageStale
                        ? "border-l-2 border-l-amber-400/80"
                        : "border-l-2 border-l-transparent"
                    } ${
                      isActive
                        ? "bg-sky-500/15 ring-1 ring-inset ring-sky-400/50"
                        : isSelected
                          ? "bg-sky-500/10"
                          : file.isCoverageStale
                            ? "bg-amber-500/[0.03] hover:bg-amber-500/[0.07]"
                            : "hover:bg-[#171e2b]"
                    }`}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const alignRight = isNumericColumn(cell.column.id);
                      return (
                        <td
                          key={cell.id}
                          className={`px-3.5 py-2.5 align-middle ${
                            alignRight ? "text-right" : "text-left"
                          } ${cell.column.id === "path" ? "max-w-[340px]" : "whitespace-nowrap"}`}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1f2837] bg-[#0e131c] px-4 py-2 text-[11px] text-slate-500">
        <span>
          Showing <span className="font-mono text-slate-300">{rows.length}</span> of{" "}
          <span className="font-mono text-slate-300">{files.length}</span> analyzed files
        </span>
        <span className="hidden items-center gap-3 sm:inline-flex">
          <span>
            <kbd className="rounded border border-slate-700 bg-slate-800/80 px-1 py-0.5 font-mono text-[10px] text-slate-300">
              /
            </kbd>{" "}
            search
          </span>
          <span>
            <kbd className="rounded border border-slate-700 bg-slate-800/80 px-1 py-0.5 font-mono text-[10px] text-slate-300">
              j
            </kbd>
            /
            <kbd className="rounded border border-slate-700 bg-slate-800/80 px-1 py-0.5 font-mono text-[10px] text-slate-300">
              k
            </kbd>{" "}
            navigate
          </span>
          <span>
            <kbd className="rounded border border-slate-700 bg-slate-800/80 px-1 py-0.5 font-mono text-[10px] text-slate-300">
              Enter
            </kbd>{" "}
            inspect
          </span>
        </span>
      </div>
    </section>
  );
}
