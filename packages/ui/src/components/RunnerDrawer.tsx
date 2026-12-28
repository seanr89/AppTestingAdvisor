import type { RunStatus } from "@ata/shared";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Loader2,
  RotateCw,
  Square,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { tryCopyToClipboard } from "../lib/export-utils";

export type RunnerDisplayStatus = RunStatus | "timeout";

export interface RunnerLogLine {
  id: number;
  stream: "stdout" | "stderr" | "system";
  text: string;
  timestamp: string;
}

export interface RunnerDrawerProps {
  isOpen: boolean;
  isMinimized: boolean;
  runId: string | null;
  command: string | null;
  status: RunnerDisplayStatus;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  logs: readonly RunnerLogLine[];
  errorMessage: string | null;
  isCancelling: boolean;
  isStartingRun?: boolean;
  onCancel: () => void;
  onRerun?: () => void;
  onNotify?: (tone: "success" | "error" | "info", message: string) => void;
  onToggleMinimize: () => void;
  onClose: () => void;
}

function formatElapsedMs(elapsedMs: number): string {
  const safeSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const mins = Math.floor(safeSeconds / 60);
  const secs = safeSeconds % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}:${String(remMins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function getStatusMeta(status: RunnerDisplayStatus): {
  label: string;
  pillClass: string;
} {
  switch (status) {
    case "queued":
      return {
        label: "queued",
        pillClass: "border-slate-600/60 bg-slate-800/70 text-slate-200",
      };
    case "running":
      return {
        label: "running",
        pillClass: "border-sky-500/45 bg-sky-500/15 text-sky-200",
      };
    case "completed":
      return {
        label: "completed",
        pillClass: "border-emerald-500/45 bg-emerald-500/15 text-emerald-200",
      };
    case "failed":
      return {
        label: "failed",
        pillClass: "border-rose-500/45 bg-rose-500/15 text-rose-200",
      };
    case "cancelled":
      return {
        label: "cancelled",
        pillClass: "border-amber-500/45 bg-amber-500/15 text-amber-200",
      };
    case "timeout":
      return {
        label: "timeout",
        pillClass: "border-orange-500/45 bg-orange-500/15 text-orange-200",
      };
  }
}

function StatusIcon({ status }: { status: RunnerDisplayStatus }) {
  switch (status) {
    case "running":
      return <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />;
    case "queued":
      return <Clock className="h-3 w-3" aria-hidden="true" />;
    case "completed":
      return <CheckCircle2 className="h-3 w-3" aria-hidden="true" />;
    case "failed":
      return <XCircle className="h-3 w-3" aria-hidden="true" />;
    case "cancelled":
      return <Square className="h-2.5 w-2.5" aria-hidden="true" />;
    case "timeout":
      return <Clock className="h-3 w-3" aria-hidden="true" />;
  }
}

export function RunnerDrawer({
  isOpen,
  isMinimized,
  runId,
  command,
  status,
  startedAt,
  finishedAt,
  exitCode,
  logs,
  errorMessage,
  isCancelling,
  isStartingRun = false,
  onCancel,
  onRerun,
  onNotify,
  onToggleMinimize,
  onClose,
}: RunnerDrawerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedLogs, setCopiedLogs] = useState(false);
  const isActive = status === "queued" || status === "running";

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleCopyLogs = async () => {
    if (logs.length === 0) {
      return;
    }
    const text = logs.map((entry) => entry.text).join("\n");
    const copied = await tryCopyToClipboard(text);
    if (copied) {
      setCopiedLogs(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedLogs(false);
      }, 2000);
    } else {
      onNotify?.("error", "Clipboard is unavailable in this context.");
    }
  };

  useEffect(() => {
    if (!isOpen || !isActive) {
      return;
    }
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isOpen, isActive]);

  // Auto-scroll to bottom when new log lines arrive while expanded.
  useEffect(() => {
    if (!isOpen || isMinimized) {
      return;
    }
    const el = scrollRef.current;
    if (el && logs.length >= 0) {
      el.scrollTop = el.scrollHeight;
    }
  }, [isOpen, isMinimized, logs.length]);

  if (!isOpen) {
    return null;
  }

  const startMs = startedAt ? Date.parse(startedAt) : nowMs;
  const endMs = finishedAt ? Date.parse(finishedAt) : nowMs;
  const elapsedLabel = formatElapsedMs(
    Number.isFinite(startMs) && Number.isFinite(endMs) ? endMs - startMs : 0,
  );
  const meta = getStatusMeta(status);

  return (
    <section
      aria-label="Live coverage runner"
      data-testid="runner-drawer"
      data-run-status={status}
      data-minimized={isMinimized ? "true" : "false"}
      className="shrink-0 border-t border-[#263246] bg-[#090d13] shadow-[0_-8px_24px_rgba(0,0,0,0.45)]"
    >
      {/* Header / Control Bar */}
      <div className="flex h-10 items-center justify-between gap-3 border-b border-[#1b2433] bg-[#0e131c] px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-sky-400" aria-hidden="true" />
          <span className="shrink-0 text-xs font-semibold text-slate-200">Live Runner</span>

          <span
            data-testid="runner-status-badge"
            className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide ${meta.pillClass}`}
          >
            <StatusIcon status={status} />
            {meta.label}
          </span>

          <span
            data-testid="runner-elapsed-timer"
            className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-slate-400"
            title="Elapsed time"
          >
            <Clock className="h-3 w-3 text-slate-500" aria-hidden="true" />
            {elapsedLabel}
          </span>

          {exitCode !== null ? (
            <span className="hidden shrink-0 font-mono text-[10.5px] text-slate-400 sm:inline">
              exit {exitCode}
            </span>
          ) : null}

          {command ? (
            <span
              className="hidden min-w-0 truncate rounded border border-[#1f2837] bg-[#090d13] px-2 py-0.5 font-mono text-[10.5px] text-slate-300 md:inline"
              title={runId ? `${command} (${runId})` : command}
            >
              $ {command}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="hidden font-mono text-[10px] text-slate-500 sm:inline">
            {logs.length} {logs.length === 1 ? "line" : "lines"}
          </span>

          <button
            type="button"
            onClick={() => void handleCopyLogs()}
            disabled={logs.length === 0}
            title={logs.length === 0 ? "No log output to copy" : "Copy runner logs to clipboard"}
            className="inline-flex h-6 items-center gap-1 rounded border border-[#2a364a] bg-[#141a25] px-2 text-[11px] font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#1b2231] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {copiedLogs ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                <span className="text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 text-slate-300" aria-hidden="true" />
                <span>Copy Logs</span>
              </>
            )}
          </button>

          {!isActive && onRerun ? (
            <button
              type="button"
              onClick={onRerun}
              disabled={isStartingRun}
              title="Re-run the last coverage command"
              className="inline-flex h-6 items-center gap-1 rounded border border-sky-500/45 bg-sky-500/15 px-2 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              {isStartingRun ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCw className="h-3 w-3" aria-hidden="true" />
              )}
              <span>Re-run</span>
            </button>
          ) : null}

          {isActive ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={isCancelling}
              className="inline-flex h-6 items-center gap-1 rounded border border-rose-500/45 bg-rose-500/15 px-2 text-[11px] font-medium text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              {isCancelling ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
              )}
              <span>{isCancelling ? "Cancelling…" : "Cancel Run"}</span>
            </button>
          ) : null}

          <button
            type="button"
            onClick={onToggleMinimize}
            aria-label={isMinimized ? "Expand runner drawer" : "Minimize runner drawer"}
            title={isMinimized ? "Expand runner drawer" : "Minimize runner drawer"}
            className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {isMinimized ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close runner drawer"
            title="Close runner drawer"
            className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Collapsible Log Body */}
      {!isMinimized ? (
        <div className="flex flex-col">
          {errorMessage ? (
            <div
              role="alert"
              className="flex items-center gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-[11px] text-rose-200"
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" aria-hidden="true" />
              <span className="truncate">{errorMessage}</span>
            </div>
          ) : null}

          <div
            ref={scrollRef}
            role="log"
            aria-live="polite"
            aria-label="Coverage run output logs"
            data-testid="runner-log-output"
            className="h-48 overflow-y-auto bg-[#070a0f] px-3 py-2 font-mono text-[11.5px] leading-[1.55]"
          >
            {logs.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-slate-500">
                {isActive ? "Waiting for runner output…" : "No log output captured."}
              </div>
            ) : (
              logs.map((entry) => (
                <div
                  key={entry.id}
                  data-stream={entry.stream}
                  className={
                    entry.stream === "stderr"
                      ? "border-l-2 border-rose-500/70 bg-rose-500/[0.06] pl-2.5 pr-2 text-rose-300 whitespace-pre-wrap break-words"
                      : entry.stream === "system"
                        ? "border-l-2 border-sky-500/45 pl-2.5 pr-2 text-sky-300/90 italic whitespace-pre-wrap break-words"
                        : "border-l-2 border-transparent pl-2.5 pr-2 text-slate-200 whitespace-pre-wrap break-words"
                  }
                >
                  {entry.text}
                </div>
              ))
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}
