import type { Ecosystem, FileAnalysisRecord } from "@ata/shared";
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
import { useMemo, useState } from "react";
import {
  formatPercent,
  formatScore,
  getUncoveredBranchCount,
  splitPathDirAndName,
} from "../lib/coverage";
import { CoverageBar, coverageTextClass, EcosystemBadge } from "./Badges";

export type EcosystemFilter = "all" | Ecosystem;

export interface PriorityQueueRow extends FileAnalysisRecord {
  uncoveredBranches: number;
}

export interface PriorityQueueProps {
  files: readonly FileAnalysisRecord[];
  ecosystems: readonly Ecosystem[];
  selectedFilePath: string | null;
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
  onSelectFile,
}: PriorityQueueProps) {
  const [ecosystemFilter, setEcosystemFilter] = useState<EcosystemFilter>("all");
  const [search, setSearch] = useState("");
  const [staleOnly, setStaleOnly] = useState(false);

  const hasAnyRiskScores = useMemo(() => files.some((file) => file.riskScore > 0), [files]);
  const staleCount = useMemo(() => files.filter((file) => file.isCoverageStale).length, [files]);

  const [sorting, setSorting] = useState<SortingState>(() =>
    hasAnyRiskScores
      ? [{ id: "riskScore", desc: true }]
      : [
          { id: "uncoveredBranches", desc: true },
          { id: "branchCoveragePct", desc: false },
        ],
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
              <div className="min-w-0 truncate font-mono text-xs">
                {dir ? <span className="text-slate-500">{dir}</span> : null}
                <span className="font-medium text-slate-100">{name}</span>
              </div>
              {file.isCoverageStale ? (
                <span
                  title="Source file was modified after the coverage report was generated"
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
                >
                  <AlertTriangle className="h-2.5 w-2.5 text-amber-400" aria-hidden="true" />
                  Stale
                </span>
              ) : null}
              {file.inCurrentDiff ? (
                <span className="inline-flex shrink-0 items-center rounded border border-sky-500/35 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300">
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
        accessorKey: "uncoveredBranches",
        header: "Uncov. Branches",
        cell: ({ row }) => {
          const count = row.original.uncoveredBranches;
          const total = row.original.totalBranches;
          if (total === 0) {
            return <span className="font-mono text-xs text-slate-500">0</span>;
          }
          return (
            <span
              className={`font-mono text-xs font-medium ${
                count > 0 ? "text-amber-300" : "text-emerald-400"
              }`}
            >
              {count}
              <span className="font-normal text-slate-500"> / {total}</span>
            </span>
          );
        },
      },
      {
        accessorKey: "commits90d",
        header: "Git Churn",
        cell: ({ getValue }) => {
          const commits = getValue<number>();
          return (
            <span className="inline-flex items-center justify-end gap-1 font-mono text-xs text-slate-300">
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
          const score = row.original.riskScore;
          const badgeClass =
            score >= 15
              ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
              : score >= 5
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : score > 0
                  ? "border-sky-500/30 bg-sky-500/10 text-sky-200"
                  : "border-slate-700/60 bg-slate-800/40 text-slate-400";
          return (
            <div className="flex items-center justify-end gap-1.5">
              <span
                className={`inline-flex min-w-[3.25rem] justify-center rounded border px-1.5 py-0.5 font-mono text-xs font-medium ${badgeClass}`}
              >
                {formatScore(score)}
              </span>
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
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const filterPills: { value: EcosystemFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: files.length },
    ...ecosystems.map((eco) => ({
      value: eco as EcosystemFilter,
      label: eco === "node-ts" ? "Node/TS" : ".NET",
      count: files.filter((file) => file.ecosystem === eco).length,
    })),
  ];

  const isNumericColumn = (id: string) =>
    id === "lineCoveragePct" ||
    id === "branchCoveragePct" ||
    id === "uncoveredBranches" ||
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
        <table className="w-full min-w-[780px] border-collapse text-left">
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
                      className={`px-4 py-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase ${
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
                  No files match the current filters.
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => {
                const isSelected = row.original.path === selectedFilePath;
                return (
                  <tr
                    key={row.id}
                    tabIndex={0}
                    onClick={() => onSelectFile(row.original.path)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onSelectFile(row.original.path);
                      }
                    }}
                    className={`cursor-pointer transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 ${
                      isSelected ? "bg-sky-500/10" : "hover:bg-[#171e2b]"
                    }`}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const alignRight = isNumericColumn(cell.column.id);
                      return (
                        <td
                          key={cell.id}
                          className={`px-4 py-2.5 align-middle ${
                            alignRight ? "text-right" : "text-left"
                          } ${cell.column.id === "path" ? "max-w-[360px]" : "whitespace-nowrap"}`}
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
        <span className="hidden sm:inline">Click any row to open the Split Source Inspector</span>
      </div>
    </section>
  );
}
