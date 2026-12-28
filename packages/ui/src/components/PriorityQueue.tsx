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
  Search,
  X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import {
  formatEcosystemLabel,
  formatPercent,
  getUncoveredBranchCount,
  splitPathDirAndName,
} from "../lib/coverage";
import {
  getAdvisoryCategoryMeta,
  getFileMaxComplexity,
  getHighestRiskSymbol,
  getTopAdvisoryCategory,
} from "../lib/risk";
import { CoverageBar, coverageTextClass, EcosystemBadge } from "./Badges";
import { RiskBreakdownPopover } from "./RiskBreakdownPopover";

export type EcosystemFilter = "all" | Ecosystem;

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
  onSelectFile: (filePath: string) => void;
}

export function filterPriorityQueueRows(
  files: readonly FileAnalysisRecord[],
  options: {
    ecosystem: EcosystemFilter;
    search: string;
    staleOnly?: boolean;
  },
): PriorityQueueRow[] {
  const query = options.search.trim().toLowerCase();
  return files
    .filter((file) => {
      if (options.ecosystem !== "all" && file.ecosystem !== options.ecosystem) {
        return false;
      }
      if (options.staleOnly && !file.isCoverageStale) {
        return false;
      }
      if (query.length > 0 && !file.path.toLowerCase().includes(query)) {
        return false;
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
  return <ArrowUpDown className="h-3 w-3 text-slate-600" aria-hidden="true" />;
}

export function PriorityQueue({
  files,
  ecosystems,
  selectedFilePath,
  diffOnly = false,
  onSelectFile,
}: PriorityQueueProps) {
  const [ecosystemFilter, setEcosystemFilter] = useState<EcosystemFilter>("all");
  const [search, setSearch] = useState("");
  const [staleOnly, setStaleOnly] = useState(false);

  const staleCount = useMemo(() => files.filter((file) => file.isCoverageStale).length, [files]);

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
        ecosystem: ecosystemFilter,
        search,
        staleOnly,
      }),
    [files, ecosystemFilter, search, staleOnly],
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

  const filterPills: { value: EcosystemFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: files.length },
    ...ecosystems.map((eco) => ({
      value: eco as EcosystemFilter,
      label: formatEcosystemLabel(eco),
      count: files.filter((file) => file.ecosystem === eco).length,
    })),
  ];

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
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1f2837] px-4 py-3">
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
              const active = ecosystemFilter === pill.value;
              return (
                <button
                  key={pill.value}
                  type="button"
                  onClick={() => setEcosystemFilter(pill.value)}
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
              onClick={() => setStaleOnly((prev) => !prev)}
              aria-pressed={staleOnly}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                staleOnly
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
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Filter file path…"
            aria-label="Filter files by path"
            className="h-8 w-full rounded-md border border-[#2a364a] bg-[#0b0e14] pr-7 pl-8 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
          />
          {search ? (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label="Clear search"
              className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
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
            {table.getRowModel().rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length}
                  className="px-4 py-12 text-center text-xs text-slate-400"
                >
                  {diffOnly && files.length === 0
                    ? "No modified files detected in the current Git diff."
                    : "No files match the current filters."}
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => {
                const file = row.original;
                const isSelected = file.path === selectedFilePath;
                return (
                  <tr
                    key={row.id}
                    tabIndex={0}
                    data-stale={file.isCoverageStale ? "true" : undefined}
                    onClick={() => onSelectFile(file.path)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectFile(file.path);
                      }
                    }}
                    className={`cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 ${
                      file.isCoverageStale
                        ? "border-l-2 border-l-amber-400/80"
                        : "border-l-2 border-l-transparent"
                    } ${
                      isSelected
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
      <div className="flex items-center justify-between border-t border-[#1f2837] bg-[#0e131c] px-4 py-2 text-[11px] text-slate-500">
        <span>
          Showing <span className="font-mono text-slate-300">{rows.length}</span> of{" "}
          <span className="font-mono text-slate-300">{files.length}</span> analyzed files
        </span>
        <span className="hidden sm:inline">
          Hover or focus any Risk Score badge for exact factor breakdown
        </span>
      </div>
    </section>
  );
}
