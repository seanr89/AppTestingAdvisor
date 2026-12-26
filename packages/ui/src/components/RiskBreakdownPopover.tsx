import type { RiskBreakdown } from "@ata/shared";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatScore } from "../lib/coverage";
import { computeRiskBreakdownProduct, formatRiskFactor, getRiskScoreBadgeClass } from "../lib/risk";

export interface RiskBreakdownPopoverProps {
  /** Displayed numeric score (file riskScore or symbol riskScore). */
  score: number;
  /** Factor breakdown from symbol.riskBreakdown (or highest-risk symbol for a file row). */
  breakdown: RiskBreakdown | null;
  /** Label shown as the breakdown subject (e.g., symbol name or file name). */
  subjectLabel: string;
  /** Optional subtitle (e.g., "Top-risk symbol" or "Public endpoint"). */
  subjectHint?: string;
  /** Accessible label for the trigger button/badge. */
  ariaLabel?: string;
  /** Optional extra class names for the trigger element. */
  triggerClassName?: string;
}

interface PopoverCoords {
  top: number;
  left: number;
  placement: "top" | "bottom";
}

export function RiskBreakdownPopover({
  score,
  breakdown,
  subjectLabel,
  subjectHint,
  ariaLabel,
  triggerClassName = "",
}: RiskBreakdownPopoverProps) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords>({ top: 0, left: 0, placement: "bottom" });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const tooltipId = useId();

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const popoverWidth = 280;
    const estimatedHeight = 200;
    const viewportWidth = window.innerWidth || 1280;
    const viewportHeight = window.innerHeight || 720;

    let left = rect.right - popoverWidth;
    if (left < 12) {
      left = Math.max(12, rect.left);
    }
    if (left + popoverWidth > viewportWidth - 12) {
      left = Math.max(12, viewportWidth - popoverWidth - 12);
    }

    const spaceBelow = viewportHeight - rect.bottom;
    if (spaceBelow < estimatedHeight && rect.top > estimatedHeight) {
      setCoords({
        top: rect.top - 8,
        left,
        placement: "top",
      });
    } else {
      setCoords({
        top: rect.bottom + 8,
        left,
        placement: "bottom",
      });
    }
  }, []);

  useLayoutEffect(() => {
    if (open) {
      updatePosition();
    }
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const handleScrollOrResize = () => updatePosition();
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("scroll", handleScrollOrResize, true);
    window.addEventListener("resize", handleScrollOrResize);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("scroll", handleScrollOrResize, true);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [open, updatePosition]);

  const badgeClass = getRiskScoreBadgeClass(score);
  const symbolProduct = breakdown ? computeRiskBreakdownProduct(breakdown) : null;

  const popoverContent =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            id={tooltipId}
            role="tooltip"
            data-testid="risk-breakdown-popover"
            style={{
              top: coords.top,
              left: coords.left,
              transform: coords.placement === "top" ? "translateY(-100%)" : undefined,
            }}
            onMouseEnter={() => setOpen(true)}
            onMouseLeave={() => setOpen(false)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            className="fixed z-50 w-[280px] rounded-lg border border-[#2e3b50] bg-[#0f1520] p-3 text-left shadow-2xl shadow-black/60"
          >
            <div className="flex items-start justify-between gap-2 border-b border-[#1f2837] pb-2">
              <div className="min-w-0">
                <div className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                  Risk Breakdown
                </div>
                <div
                  className="truncate font-mono text-xs font-medium text-slate-100"
                  title={subjectLabel}
                >
                  {subjectLabel}
                </div>
                {subjectHint ? (
                  <div className="text-[10px] text-slate-500">{subjectHint}</div>
                ) : null}
              </div>
              <span
                className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 font-mono text-xs font-semibold ${badgeClass}`}
              >
                {formatScore(score)}
              </span>
            </div>

            {breakdown ? (
              <div className="mt-2.5 space-y-2">
                <dl className="grid grid-cols-1 gap-1 font-mono text-[11px]">
                  <div className="flex items-center justify-between rounded bg-[#141c2a] px-2.5 py-1">
                    <dt className="text-slate-400">gapFactor</dt>
                    <dd className="font-semibold text-amber-200">
                      {formatRiskFactor(breakdown.gapFactor)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[#141c2a] px-2.5 py-1">
                    <dt className="text-slate-400">complexityFactor</dt>
                    <dd className="font-semibold text-sky-200">
                      {formatRiskFactor(breakdown.complexityFactor)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[#141c2a] px-2.5 py-1">
                    <dt className="text-slate-400">churnWeight</dt>
                    <dd className="font-semibold text-emerald-200">
                      {formatRiskFactor(breakdown.churnWeight)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between rounded bg-[#141c2a] px-2.5 py-1">
                    <dt className="text-slate-400">visibilityWeight</dt>
                    <dd className="font-semibold text-violet-200">
                      {formatRiskFactor(breakdown.visibilityWeight)}
                    </dd>
                  </div>
                </dl>

                <div className="rounded border border-[#1f2837] bg-[#0b1018] px-2 py-1.5 font-mono text-[10px] text-slate-400">
                  <div>
                    {formatRiskFactor(breakdown.gapFactor)} ×{" "}
                    {formatRiskFactor(breakdown.complexityFactor)} ×{" "}
                    {formatRiskFactor(breakdown.churnWeight)} ×{" "}
                    {formatRiskFactor(breakdown.visibilityWeight)}
                    {symbolProduct !== null ? (
                      <span className="text-slate-200"> = {formatScore(symbolProduct)}</span>
                    ) : null}
                  </div>
                  {typeof breakdown.cyclomaticComplexity === "number" ||
                  typeof breakdown.uncoveredBranches === "number" ||
                  typeof breakdown.commits90d === "number" ? (
                    <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500">
                      {typeof breakdown.uncoveredBranches === "number" ? (
                        <span>{breakdown.uncoveredBranches} uncov br</span>
                      ) : null}
                      {typeof breakdown.uncoveredLines === "number" ? (
                        <span>{breakdown.uncoveredLines} uncov ln</span>
                      ) : null}
                      {typeof breakdown.cyclomaticComplexity === "number" ? (
                        <span>CC {breakdown.cyclomaticComplexity}</span>
                      ) : null}
                      {typeof breakdown.commits90d === "number" ? (
                        <span>{breakdown.commits90d} commits</span>
                      ) : null}
                      {breakdown.inCurrentDiff ? (
                        <span className="text-sky-300">in diff</span>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {subjectHint?.includes("Top-risk symbol") &&
                symbolProduct !== null &&
                Math.abs(score - symbolProduct) >= 0.05 ? (
                  <p className="text-[10px] leading-snug text-slate-500">
                    File score rolls up top symbol + 0.25 × remaining symbols.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-2.5 text-[11px] leading-relaxed text-slate-400">
                No AST symbol risk breakdown available for this item.
              </p>
            )}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-describedby={open ? tooltipId : undefined}
        aria-label={
          ariaLabel ?? `Risk score ${formatScore(score)} for ${subjectLabel}. View breakdown.`
        }
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className={`inline-flex min-w-[3.25rem] cursor-help justify-center rounded border px-1.5 py-0.5 font-mono text-xs font-medium transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${badgeClass} ${triggerClassName}`}
      >
        {formatScore(score)}
      </button>
      {popoverContent}
    </>
  );
}
