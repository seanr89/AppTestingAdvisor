import type { WorkspaceAnalysis } from "@ata/shared";
import { AlertTriangle, FileCode2, GitBranch, Layers, ShieldAlert } from "lucide-react";
import { computeHighRiskKpi, formatPercent, getCoverageTone } from "../lib/coverage";

export type KpiFilterTarget = "all" | "uncovered-branches" | "high-risk";

export interface KpiStripProps {
  analysis: WorkspaceAnalysis;
  activeFilter?: KpiFilterTarget | null;
  onFilterSelect?: (target: KpiFilterTarget) => void;
}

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

export function KpiStrip({ analysis, activeFilter = null, onFilterSelect }: KpiStripProps) {
  const { summary } = analysis;
  const uncoveredBranches = Math.max(0, summary.totalBranches - summary.coveredBranches);
  const highRisk = computeHighRiskKpi(analysis);
  const branchTone = getCoverageTone(summary.branchCoveragePct);
  const lineTone = getCoverageTone(summary.lineCoveragePct);

  const cards: {
    label: string;
    value: string;
    sub: string;
    icon: typeof GitBranch;
    tone: "good" | "warn" | "bad" | "neutral";
    barPct: number | null;
    filterTarget?: KpiFilterTarget;
    filterTitle?: string;
  }[] = [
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
      tone: "neutral",
      barPct: null,
      filterTarget: "all",
      filterTitle: "Show all analyzed files and reset queue filters",
    },
    {
      label: "Uncovered Branches",
      value: String(uncoveredBranches),
      sub:
        summary.staleFileCount > 0
          ? `${summary.staleFileCount} stale file${summary.staleFileCount === 1 ? "" : "s"}`
          : "Partial or missed conditions",
      icon: AlertTriangle,
      tone: uncoveredBranches === 0 ? "good" : "warn",
      barPct: null,
      filterTarget: "uncovered-branches",
      filterTitle: "Filter Priority Queue to files with uncovered branches",
    },
    {
      label: "High-Risk Items",
      value: String(highRisk.count),
      sub: highRisk.unitLabel,
      icon: ShieldAlert,
      tone: highRisk.count === 0 ? "good" : "bad",
      barPct: null,
      filterTarget: "high-risk",
      filterTitle: "Filter Priority Queue to high-risk files",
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

        const content = (
          <>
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
          </>
        );

        if (onFilterSelect && card.filterTarget) {
          const isToggle = card.filterTarget !== "all";
          const isActive = isToggle && activeFilter === card.filterTarget;
          return (
            <button
              key={card.label}
              type="button"
              aria-pressed={isToggle ? isActive : undefined}
              title={card.filterTitle}
              onClick={() => onFilterSelect(card.filterTarget ?? "all")}
              className={`w-full rounded-lg border px-4 py-3 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                isActive
                  ? card.filterTarget === "high-risk"
                    ? "border-rose-400/60 bg-rose-500/10"
                    : "border-amber-400/60 bg-amber-500/10"
                  : "border-[#1f2837] bg-[#111620] hover:border-slate-500 hover:bg-[#151c29]"
              }`}
            >
              {content}
            </button>
          );
        }

        return (
          <div
            key={card.label}
            className="rounded-lg border border-[#1f2837] bg-[#111620] px-4 py-3 shadow-sm"
          >
            {content}
          </div>
        );
      })}
    </section>
  );
}
