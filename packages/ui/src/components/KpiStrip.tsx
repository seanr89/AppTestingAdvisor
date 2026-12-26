import type { WorkspaceAnalysis } from "@ata/shared";
import { AlertTriangle, FileCode2, GitBranch, Layers, ShieldAlert } from "lucide-react";
import { computeHighRiskKpi, formatPercent, getCoverageTone } from "../lib/coverage";

function toneAccent(tone: "good" | "warn" | "bad" | "neutral"): string {
  switch (tone) {
    case "good":
      return "text-emerald-300";
    case "warn":
      return "text-amber-300";
    case "bad":
      return "text-rose-300";
    default:
      return "text-slate-100";
  }
}

export function KpiStrip({ analysis }: { analysis: WorkspaceAnalysis }) {
  const { summary } = analysis;
  const uncoveredBranches = Math.max(0, summary.totalBranches - summary.coveredBranches);
  const highRisk = computeHighRiskKpi(analysis);
  const branchTone = getCoverageTone(summary.branchCoveragePct);
  const lineTone = getCoverageTone(summary.lineCoveragePct);

  const cards = [
    {
      label: "Branch Coverage",
      value: formatPercent(summary.branchCoveragePct),
      sub: `${summary.coveredBranches} / ${summary.totalBranches} branches`,
      icon: GitBranch,
      tone: branchTone,
      barPct: summary.branchCoveragePct,
    },
    {
      label: "Line Coverage",
      value: formatPercent(summary.lineCoveragePct),
      sub: `${summary.coveredLines} / ${summary.totalLines} lines`,
      icon: Layers,
      tone: lineTone,
      barPct: summary.lineCoveragePct,
    },
    {
      label: "Analyzed Files",
      value: String(summary.totalFiles),
      sub:
        summary.excludedFiles > 0
          ? `${summary.excludedFiles} noise files excluded`
          : "Across active reports",
      icon: FileCode2,
      tone: "neutral" as const,
      barPct: null,
    },
    {
      label: "Uncovered Branches",
      value: String(uncoveredBranches),
      sub:
        summary.staleFileCount > 0
          ? `${summary.staleFileCount} stale file${summary.staleFileCount === 1 ? "" : "s"}`
          : "Partial or missed conditions",
      icon: AlertTriangle,
      tone: uncoveredBranches === 0 ? ("good" as const) : ("warn" as const),
      barPct: null,
    },
    {
      label: "High-Risk Items",
      value: String(highRisk.count),
      sub: highRisk.unitLabel,
      icon: ShieldAlert,
      tone: highRisk.count === 0 ? ("good" as const) : ("bad" as const),
      barPct: null,
    },
  ];

  return (
    <section
      aria-label="Workspace coverage summary"
      className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
    >
      {cards.map((card) => {
        const Icon = card.icon;
        const barFill =
          card.tone === "good"
            ? "bg-emerald-400"
            : card.tone === "warn"
              ? "bg-amber-400"
              : "bg-rose-400";
        return (
          <div
            key={card.label}
            className="rounded-lg border border-[#1f2837] bg-[#111620] px-4 py-3 shadow-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium tracking-wide text-slate-400 uppercase">
                {card.label}
              </span>
              <Icon className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            </div>
            <div
              className={`mt-1.5 font-mono text-2xl font-semibold tracking-tight ${toneAccent(card.tone)}`}
            >
              {card.value}
            </div>
            {card.barPct !== null ? (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full ${barFill}`}
                  style={{ width: `${Math.max(0, Math.min(100, card.barPct))}%` }}
                />
              </div>
            ) : null}
            <p className="mt-1.5 truncate font-mono text-[11px] text-slate-500">{card.sub}</p>
          </div>
        );
      })}
    </section>
  );
}
