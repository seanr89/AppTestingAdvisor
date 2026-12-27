import type { TestingSetupGap, TestingSetupGapSeverity } from "@ata/shared";
import { ChevronDown, ChevronRight, Loader2, Settings2, Wrench } from "lucide-react";
import { useState } from "react";
import { EcosystemBadge } from "./Badges";

const SEVERITY_BADGE_CLASS: Readonly<Record<TestingSetupGapSeverity, string>> = {
  high: "border-rose-500/40 bg-rose-500/15 text-rose-200",
  medium: "border-amber-500/40 bg-amber-500/15 text-amber-200",
  low: "border-sky-500/40 bg-sky-500/15 text-sky-200",
};

export interface TestingSetupBannerProps {
  gaps: readonly TestingSetupGap[];
  onConfigureGap?: (gap: TestingSetupGap) => void;
  configuringGapId?: string | null;
}

export function TestingSetupBanner({
  gaps,
  onConfigureGap,
  configuringGapId = null,
}: TestingSetupBannerProps) {
  const [isExpanded, setIsExpanded] = useState(true);

  if (gaps.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Missing Testing Setup"
      data-testid="testing-setup-banner"
      className="rounded-lg border border-amber-500/35 bg-[#1a150e]/90 shadow-sm shadow-black/30"
    >
      <button
        type="button"
        onClick={() => setIsExpanded((prev) => !prev)}
        aria-expanded={isExpanded}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-amber-500/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Wrench className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="text-xs font-semibold tracking-wide text-amber-100">
            Missing Testing Setup
          </span>
          <span className="inline-flex shrink-0 items-center rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200">
            {gaps.length} {gaps.length === 1 ? "gap" : "gaps"}
          </span>
        </div>
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-amber-200/80">
          {isExpanded ? "Hide" : "Show"}
          {isExpanded ? (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </span>
      </button>

      {isExpanded ? (
        <ul className="divide-y divide-amber-500/15 border-t border-amber-500/20">
          {gaps.map((gap) => {
            const isConfiguring = configuringGapId === gap.id;
            const isBusy = configuringGapId !== null;
            return (
              <li key={gap.id} className="px-3.5 py-2.5 text-xs">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${SEVERITY_BADGE_CLASS[gap.severity]}`}
                      >
                        {gap.severity}
                      </span>
                      {gap.ecosystem ? <EcosystemBadge ecosystem={gap.ecosystem} /> : null}
                      <code className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[11px] text-amber-100/90">
                        {gap.projectPath}
                      </code>
                      <span className="font-semibold text-slate-100">{gap.title}</span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-300">{gap.message}</p>
                    <p className="mt-1 text-[11px] text-amber-200/90">
                      <span className="font-semibold text-amber-300">Hint:</span>{" "}
                      {gap.remediationHint}
                    </p>
                  </div>
                  {onConfigureGap ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onConfigureGap(gap)}
                      aria-label={`Configure ${gap.title} for ${gap.projectPath}`}
                      className="inline-flex h-7 shrink-0 items-center gap-1.5 self-start whitespace-nowrap rounded-md border border-amber-400/45 bg-amber-500/15 px-2.5 text-[11px] font-medium text-amber-100 transition hover:bg-amber-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isConfiguring ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
                      ) : (
                        <Settings2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                      )}
                      {isConfiguring ? "Configuring…" : "Configure"}
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
