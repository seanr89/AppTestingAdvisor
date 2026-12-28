import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";

export interface AnalysisWarningsBannerProps {
  warnings: readonly string[];
}

export function AnalysisWarningsBanner({ warnings }: AnalysisWarningsBannerProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const listId = useId();

  if (warnings.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="Analysis Warnings"
      data-testid="analysis-warnings-banner"
      className="rounded-lg border border-amber-500/25 bg-amber-500/[0.06]"
    >
      <button
        type="button"
        onClick={() => setIsExpanded((prev) => !prev)}
        aria-expanded={isExpanded}
        aria-controls={listId}
        className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left transition hover:bg-amber-500/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          {isExpanded ? (
            <>
              <span className="text-xs font-semibold tracking-wide text-amber-100">
                Analysis Warnings
              </span>
              <span className="inline-flex shrink-0 items-center rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-200">
                {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}
              </span>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate text-[11px] text-amber-200/90">
                {warnings[0]}
              </span>
              {warnings.length > 1 ? (
                <span className="inline-flex shrink-0 items-center rounded-full border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-200">
                  +{warnings.length - 1} more
                </span>
              ) : null}
            </>
          )}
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
        <ul
          id={listId}
          data-testid="analysis-warnings-list"
          className="max-h-56 divide-y divide-amber-500/15 overflow-y-auto border-t border-amber-500/20"
        >
          {warnings.map((warning, idx) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: warnings are ordered diagnostic strings that may repeat
            <li key={`${idx}-${warning}`} className="flex items-start gap-2.5 px-3.5 py-2 text-xs">
              <span className="mt-0.5 shrink-0 font-mono text-[10px] text-amber-300/75">
                {idx + 1}.
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-amber-100/90">
                {warning}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
