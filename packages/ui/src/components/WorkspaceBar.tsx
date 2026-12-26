import type { WorkspaceAnalysis } from "@ata/shared";
import { FolderOpen, GitBranch, RefreshCw, ShieldCheck } from "lucide-react";
import { EcosystemBadge, FreshnessPill } from "./Badges";

export interface WorkspaceBarProps {
  analysis: WorkspaceAnalysis | null;
  isRefreshing: boolean;
  onOpenPicker: () => void;
  onRefresh: () => void;
  onLogoClick: () => void;
}

export function WorkspaceBar({
  analysis,
  isRefreshing,
  onOpenPicker,
  onRefresh,
  onLogoClick,
}: WorkspaceBarProps) {
  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#1f2837] bg-[#0e131c]/95 px-4 backdrop-blur">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onLogoClick}
          className="flex shrink-0 items-center gap-2 rounded-md px-1.5 py-1 text-left transition hover:bg-slate-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          title="Return to Priority Queue"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md border border-sky-500/30 bg-sky-500/15 text-sky-300">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="hidden text-sm font-semibold tracking-tight text-slate-100 sm:inline">
            AppTestingAdvisor
          </span>
        </button>

        <span aria-hidden="true" className="h-5 w-px bg-[#1f2837]" />

        {analysis ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center gap-2">
                <span className="truncate font-mono text-sm font-semibold text-slate-100">
                  {analysis.workspaceName}
                </span>
                {analysis.gitBranch ? (
                  <span className="hidden items-center gap-1 rounded border border-slate-700/70 bg-slate-800/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 md:inline-flex">
                    <GitBranch className="h-3 w-3 text-slate-400" aria-hidden="true" />
                    {analysis.gitBranch}
                  </span>
                ) : null}
              </div>
              <span
                className="hidden truncate font-mono text-[11px] text-slate-400 lg:inline"
                title={analysis.workspacePath}
              >
                {analysis.workspacePath}
              </span>
            </div>

            <div className="hidden items-center gap-1.5 md:flex">
              {analysis.ecosystems.map((eco) => (
                <EcosystemBadge key={eco} ecosystem={eco} />
              ))}
            </div>

            <div className="hidden sm:flex">
              <FreshnessPill
                staleFileCount={analysis.summary.staleFileCount}
                reportCount={analysis.reports.length}
              />
            </div>
          </div>
        ) : (
          <span className="text-xs text-slate-400">No active repository</span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {analysis ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            title="Re-scan workspace analysis"
            aria-label="Re-scan workspace analysis"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#2a364a] bg-[#141a25] text-slate-300 transition hover:border-slate-500 hover:bg-[#1b2231] hover:text-slate-100 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        ) : null}

        <button
          type="button"
          onClick={onOpenPicker}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2e3b50] bg-[#161c28] px-3 text-xs font-medium text-slate-100 transition hover:border-sky-400/60 hover:bg-[#1c2434] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <FolderOpen className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          <span>{analysis ? "Switch Workspace" : "Open Workspace"}</span>
        </button>
      </div>
    </header>
  );
}
