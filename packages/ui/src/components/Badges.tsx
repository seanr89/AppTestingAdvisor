import type { Ecosystem } from "@ata/shared";
import { AlertTriangle, CheckCircle2, FileWarning } from "lucide-react";
import { formatEcosystemLabel, getCoverageTone } from "../lib/coverage";

export function EcosystemBadge({ ecosystem }: { ecosystem: Ecosystem }) {
  const badgeClass =
    ecosystem === "node-ts"
      ? "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-emerald-300"
      : ecosystem === "flutter-dart"
        ? "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-cyan-300"
        : "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-violet-500/30 bg-violet-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-violet-300";
  const dotClass =
    ecosystem === "node-ts"
      ? "h-1.5 w-1.5 rounded-full bg-emerald-400"
      : ecosystem === "flutter-dart"
        ? "h-1.5 w-1.5 rotate-45 rounded-[1px] bg-cyan-400"
        : "h-1.5 w-1.5 rounded-sm bg-violet-400";
  return (
    <span className={badgeClass}>
      <span aria-hidden="true" className={dotClass} />
      {formatEcosystemLabel(ecosystem)}
    </span>
  );
}

export function FreshnessPill({
  staleFileCount,
  reportCount,
}: {
  staleFileCount: number;
  reportCount: number;
}) {
  if (reportCount === 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-slate-600/50 bg-slate-800/70 px-2.5 py-0.5 text-xs font-medium text-slate-300">
        <FileWarning className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
        No Reports
      </span>
    );
  }

  if (staleFileCount > 0) {
    return (
      <span
        role="status"
        data-testid="workspace-stale-badge"
        title="One or more source files were modified after their coverage report was generated. Re-run tests to refresh."
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-400/55 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-100 shadow-sm shadow-amber-950/40"
      >
        <AlertTriangle className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
        {staleFileCount} Stale {staleFileCount === 1 ? "File" : "Files"}
      </span>
    );
  }

  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
      Reports Fresh
    </span>
  );
}

export function CoverageBar({ pct }: { pct: number }) {
  const tone = getCoverageTone(pct);
  const fillClass =
    tone === "good" ? "bg-emerald-400" : tone === "warn" ? "bg-amber-400" : "bg-rose-400";
  const clamped = Math.max(0, Math.min(100, pct));

  return (
    <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-800" aria-hidden="true">
      <div className={`h-full rounded-full ${fillClass}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function coverageTextClass(pct: number): string {
  const tone = getCoverageTone(pct);
  if (tone === "good") {
    return "text-emerald-300";
  }
  if (tone === "warn") {
    return "text-amber-300";
  }
  return "text-rose-300";
}
