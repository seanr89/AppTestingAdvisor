import type { WorkspaceAnalysis } from "@ata/shared";
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, FileCode2, Play, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { formatReportFormatLabel, formatReportTimestamp } from "../lib/coverage";
import { EcosystemBadge, FreshnessPill } from "./Badges";

export interface ReportDiagnosticsPopoverProps {
  analysis: WorkspaceAnalysis;
  isRunActive?: boolean;
  isStartingRun?: boolean;
  onRunCoverage?: () => void;
}

export function ReportDiagnosticsPopover({
  analysis,
  isRunActive = false,
  isStartingRun = false,
  onRunCoverage,
}: ReportDiagnosticsPopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const prevWorkspacePathRef = useRef<string>(analysis.workspacePath);
  const panelId = useId();

  useEffect(() => {
    if (prevWorkspacePathRef.current === analysis.workspacePath) {
      return;
    }
    prevWorkspacePathRef.current = analysis.workspacePath;
    setIsOpen(false);
  }, [analysis.workspacePath]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const { reports, summary, warnings } = analysis;
  const staleFileCount = summary.staleFileCount;

  const handleClose = () => {
    setIsOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label="Toggle coverage report diagnostics"
        data-testid="report-diagnostics-trigger"
        className="inline-flex shrink-0 items-center gap-1 rounded-full transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
      >
        <FreshnessPill staleFileCount={staleFileCount} reportCount={reports.length} />
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${
            isOpen ? "rotate-180 text-slate-200" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {isOpen ? (
        <section
          id={panelId}
          aria-label="Coverage Report Diagnostics"
          data-testid="report-diagnostics-panel"
          className="absolute left-0 top-full z-30 mt-1.5 w-[26rem] max-w-[calc(100vw-2rem)] rounded-lg border border-[#2a364a] bg-[#0e131c] p-3 text-left shadow-2xl shadow-black/60"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#1f2837] pb-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-xs font-semibold text-slate-100">Report Diagnostics</span>
              <span className="inline-flex shrink-0 items-center rounded-full border border-slate-600/50 bg-slate-800/80 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-300">
                {reports.length} {reports.length === 1 ? "report" : "reports"}
              </span>
            </div>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close report diagnostics"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 rounded border border-[#1f2837] bg-[#141a25] px-2 py-1">
              <span className="text-slate-400">Analyzed files</span>
              <span className="font-mono font-semibold text-slate-100">{summary.totalFiles}</span>
            </div>
            <div className="flex items-center gap-1.5 rounded border border-[#1f2837] bg-[#141a25] px-2 py-1">
              <span className="text-slate-400">Excluded noise files</span>
              <span className="font-mono font-semibold text-slate-100">
                {summary.excludedFiles}
              </span>
            </div>
            {warnings.length > 0 ? (
              <div className="flex items-center gap-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-200">
                <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" aria-hidden="true" />
                <span className="font-mono font-medium">
                  {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}
                </span>
              </div>
            ) : null}
          </div>

          {staleFileCount > 0 ? (
            <div
              data-testid="diagnostics-stale-notice"
              className="mt-2.5 flex flex-col gap-2 rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-100"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
                  aria-hidden="true"
                />
                <span className="leading-relaxed">
                  {staleFileCount} source {staleFileCount === 1 ? "file was" : "files were"}{" "}
                  modified after coverage generation. Re-run coverage to refresh stale metrics.
                </span>
              </div>
              {onRunCoverage ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={isStartingRun || isRunActive}
                    onClick={() => {
                      setIsOpen(false);
                      onRunCoverage();
                    }}
                    className="inline-flex h-6 items-center gap-1 rounded border border-amber-400/50 bg-amber-500/20 px-2 text-[11px] font-medium text-amber-100 transition hover:bg-amber-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                    <span>Run Coverage Now</span>
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="mt-3">
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Loaded Reports
            </div>
            {reports.length === 0 ? (
              <p className="rounded-md border border-[#1f2837] bg-[#141a25]/60 px-2.5 py-3 text-center text-[11px] text-slate-400">
                No coverage reports loaded for this workspace.
              </p>
            ) : (
              <ul className="max-h-72 divide-y divide-[#1f2837] overflow-y-auto rounded-md border border-[#1f2837] bg-[#0b0e14]">
                {reports.map((report) => (
                  <li
                    key={`${report.ecosystem}:${report.format}:${report.path}`}
                    className="space-y-1.5 px-2.5 py-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex shrink-0 items-center rounded border border-slate-600/60 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-200">
                          {formatReportFormatLabel(report.format)}
                        </span>
                        <EcosystemBadge ecosystem={report.ecosystem} />
                      </div>
                      {report.isStale ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                          <AlertTriangle
                            className="h-2.5 w-2.5 text-amber-400"
                            aria-hidden="true"
                          />
                          Stale
                        </span>
                      ) : (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          <CheckCircle2
                            className="h-2.5 w-2.5 text-emerald-400"
                            aria-hidden="true"
                          />
                          Fresh
                        </span>
                      )}
                    </div>

                    <div className="break-all font-mono text-[11px] text-slate-200">
                      {report.path}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-slate-400">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <FileCode2 className="h-3 w-3 text-slate-500" aria-hidden="true" />
                        {report.fileCount} {report.fileCount === 1 ? "file" : "files"}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 font-mono"
                        title={report.generatedAt}
                      >
                        <Clock className="h-3 w-3 text-slate-500" aria-hidden="true" />
                        Generated: {formatReportTimestamp(report.generatedAt)}
                      </span>
                    </div>

                    {report.rebasedFrom ? (
                      <div className="break-all font-mono text-[10px] text-slate-500">
                        Rebased from: {report.rebasedFrom}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
