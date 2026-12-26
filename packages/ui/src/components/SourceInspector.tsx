import type { FileDetailResponse } from "@ata/shared";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  FileCode2,
  FlaskConical,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildLineCoverageMap,
  computeGapTargets,
  formatPercent,
  formatRelativeMtime,
  formatScore,
  getUncoveredBranchCount,
  type LineCoverageAnnotation,
  type LineCoverageStatus,
  splitPathDirAndName,
} from "../lib/coverage";
import { tokenizeSource } from "../lib/syntax-highlight";
import { coverageTextClass, EcosystemBadge } from "./Badges";

export interface SourceInspectorProps {
  detail: FileDetailResponse | null;
  isLoading: boolean;
  error: string | null;
  onBack: () => void;
}

function getLineRowClasses(status: LineCoverageStatus, isActiveGap: boolean): string {
  const ring = isActiveGap ? "ring-1 ring-inset ring-sky-400/70" : "";
  switch (status) {
    case "uncovered":
      return `border-l-[3px] border-l-rose-500 bg-rose-500/[0.08] ${ring}`;
    case "partial-branch":
      return `border-l-[3px] border-l-amber-400 bg-amber-500/[0.09] ${ring}`;
    case "covered":
      return `border-l-[3px] border-l-emerald-500/45 bg-transparent hover:bg-slate-800/30 ${ring}`;
    default:
      return `border-l-[3px] border-l-transparent bg-transparent hover:bg-slate-800/20 ${ring}`;
  }
}

function getGutterAriaLabel(
  lineNumber: number,
  status: LineCoverageStatus,
  hitCount: number | null,
  partialSummary?: string,
): string {
  const hitsSuffix = hitCount !== null ? `, ${hitCount} hits` : "";
  if (status === "partial-branch") {
    return `Line ${lineNumber}: partial branch${partialSummary ? ` — ${partialSummary}` : ""}${hitsSuffix}`;
  }
  if (status === "uncovered") {
    return `Line ${lineNumber}: uncovered${hitsSuffix}`;
  }
  if (status === "covered") {
    return `Line ${lineNumber}: covered${hitsSuffix}`;
  }
  return `Line ${lineNumber}: non-executable`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

export function SourceInspector({ detail, isLoading, error, onBack }: SourceInspectorProps) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeGapIndex, setActiveGapIndex] = useState<number>(-1);
  const [flashedLine, setFlashedLine] = useState<number | null>(null);
  const lineRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const flashTimeoutRef = useRef<number | null>(null);

  const file = detail?.file ?? null;

  const tokenizedLines = useMemo(() => {
    if (!detail) {
      return [];
    }
    return tokenizeSource(detail.content, detail.language);
  }, [detail]);

  const annotations = useMemo(() => {
    if (!file) {
      return new Map<number, LineCoverageAnnotation>();
    }
    return buildLineCoverageMap(file, tokenizedLines.length);
  }, [file, tokenizedLines.length]);

  const gapTargets = useMemo(() => {
    if (!file) {
      return [];
    }
    return computeGapTargets(annotations, tokenizedLines.length);
  }, [file, annotations, tokenizedLines.length]);

  useEffect(() => {
    return () => {
      if (flashTimeoutRef.current !== null) {
        window.clearTimeout(flashTimeoutRef.current);
      }
    };
  }, []);

  const scrollToLine = useCallback((lineNumber: number) => {
    const row = lineRefs.current.get(lineNumber);
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setFlashedLine(lineNumber);
    if (flashTimeoutRef.current !== null) {
      window.clearTimeout(flashTimeoutRef.current);
    }
    flashTimeoutRef.current = window.setTimeout(() => {
      setFlashedLine((prev) => (prev === lineNumber ? null : prev));
    }, 1100);
  }, []);

  const jumpToGap = useCallback(
    (delta: 1 | -1) => {
      if (gapTargets.length === 0) {
        return;
      }
      setActiveGapIndex((prev) => {
        const nextIndex =
          prev === -1
            ? delta === 1
              ? 0
              : gapTargets.length - 1
            : (prev + delta + gapTargets.length) % gapTargets.length;
        const target = gapTargets[nextIndex];
        if (target) {
          scrollToLine(target.lineNumber);
        }
        return nextIndex;
      });
    },
    [gapTargets, scrollToLine],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isEditableElement(event.target) || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      if (event.key === "j") {
        event.preventDefault();
        jumpToGap(1);
      } else if (event.key === "k") {
        event.preventDefault();
        jumpToGap(-1);
      } else if (event.key === "Escape") {
        event.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [jumpToGap, onBack]);

  const activeGapLine =
    activeGapIndex >= 0 ? (gapTargets[activeGapIndex]?.lineNumber ?? null) : null;

  if (isLoading) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-[#1f2837] bg-[#111620] py-20 text-sm text-slate-400">
        <Loader2 className="h-5 w-5 animate-spin text-sky-400" aria-hidden="true" />
        <span>Loading source file &amp; coverage map…</span>
      </div>
    );
  }

  if (error || !detail || !file) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-lg border border-[#1f2837] bg-[#111620] p-8 text-center">
        <p className="text-sm text-rose-300">{error ?? "Unable to load source file."}</p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#2a364a] bg-[#161c28] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#1e2636]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to Queue
        </button>
      </div>
    );
  }

  const { dir, name } = splitPathDirAndName(file.path);
  const uncoveredBranchCount = getUncoveredBranchCount(file);
  const partialBranchCount = file.branches.filter(
    (b) => b.isPartial || (b.coveredArms > 0 && b.coveredArms < b.totalArms),
  ).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#1f2837] bg-[#0d1118]">
      {/* Inspector Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1f2837] bg-[#111620] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#2a364a] bg-[#161c28] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#1d2636] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Queue
          </button>

          <div className="flex min-w-0 items-center gap-2">
            <FileCode2 className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span className="truncate font-mono text-xs" title={file.path}>
              {dir ? <span className="text-slate-500">{dir}</span> : null}
              <span className="font-semibold text-slate-100">{name}</span>
            </span>
            <EcosystemBadge ecosystem={file.ecosystem} />
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {/* Gap Navigation */}
          <div className="flex items-center gap-1 rounded-md border border-[#2a364a] bg-[#0b0e14] p-0.5">
            <button
              type="button"
              onClick={() => jumpToGap(-1)}
              disabled={gapTargets.length === 0}
              title="Previous coverage gap (k)"
              aria-label="Previous coverage gap"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-300 transition hover:bg-slate-800 disabled:opacity-35"
            >
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <span className="min-w-[4.5rem] px-1 text-center font-mono text-[11px] text-slate-400">
              {gapTargets.length === 0
                ? "0 gaps"
                : activeGapIndex >= 0
                  ? `Gap ${activeGapIndex + 1}/${gapTargets.length}`
                  : `${gapTargets.length} ${gapTargets.length === 1 ? "gap" : "gaps"}`}
            </span>
            <button
              type="button"
              onClick={() => jumpToGap(1)}
              disabled={gapTargets.length === 0}
              title="Next coverage gap (j)"
              aria-label="Next coverage gap"
              className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-300 transition hover:bg-slate-800 disabled:opacity-35"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSidebarOpen((open) => !open)}
            aria-label={sidebarOpen ? "Hide inspector sidebar" : "Show inspector sidebar"}
            title={sidebarOpen ? "Hide inspector sidebar" : "Show inspector sidebar"}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[#2a364a] bg-[#161c28] px-2 text-xs text-slate-300 transition hover:border-slate-500 hover:text-slate-100"
          >
            {sidebarOpen ? (
              <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">Inspector</span>
          </button>
        </div>
      </div>

      {/* Prominent Stale Coverage Warning Banner */}
      {file.isCoverageStale ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-amber-500/35 bg-amber-500/12 px-4 py-2.5 text-xs text-amber-100"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="font-semibold">Stale coverage report:</span>
          <span className="text-amber-100/90">
            This source file was modified after its coverage report was generated. Line and branch
            markers may not align until tests are re-run.
          </span>
          {file.sourceMtimeMs && file.reportMtimeMs ? (
            <span className="ml-auto font-mono text-[11px] text-amber-200/80">
              Source {formatRelativeMtime(file.sourceMtimeMs)} &gt; Report{" "}
              {formatRelativeMtime(file.reportMtimeMs)}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Legend Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1b2433] bg-[#0f141d] px-4 py-1.5 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm bg-emerald-500/15 text-emerald-400">
              <Check className="h-2.5 w-2.5" aria-hidden="true" />
            </span>
            Covered
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-rose-500/50 bg-rose-500/15 text-rose-300">
              <X className="h-2.5 w-2.5" aria-hidden="true" />
            </span>
            Uncovered line
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-amber-400/50 bg-amber-500/15 text-amber-300">
              <GitBranch className="h-2.5 w-2.5" aria-hidden="true" />
            </span>
            Partial branch
          </span>
        </div>
        <span className="hidden font-mono text-[10px] text-slate-500 sm:inline">
          Shortcuts: <kbd className="rounded border border-slate-700 px-1 py-0.25">j</kbd> next gap
          · <kbd className="rounded border border-slate-700 px-1 py-0.25">k</kbd> prev gap ·{" "}
          <kbd className="rounded border border-slate-700 px-1 py-0.25">Esc</kbd> queue
        </span>
      </div>

      {/* Split Panes */}
      <div
        className={`grid min-h-0 flex-1 ${
          sidebarOpen ? "grid-cols-1 lg:grid-cols-[1fr_340px]" : "grid-cols-1"
        }`}
      >
        {/* Left Pane: Syntax-Highlighted Source Code Viewer */}
        <div className="min-h-0 overflow-auto bg-[#0b0e14]">
          <table className="w-full border-collapse font-mono text-[12.5px] leading-[1.6]">
            <tbody>
              {tokenizedLines.map((tokens, idx) => {
                const lineNumber = idx + 1;
                const info = annotations.get(lineNumber) ?? {
                  lineNumber,
                  status: "neutral" as LineCoverageStatus,
                  hitCount: null,
                  partialBranches: [],
                  uncoveredBranches: [],
                  survivingMutants: [],
                  inCurrentDiff: false,
                };
                const firstPartial = info.partialBranches[0];
                const isActiveGap = activeGapLine === lineNumber;
                const isFlashed = flashedLine === lineNumber;

                return (
                  <tr
                    key={lineNumber}
                    ref={(el) => {
                      if (el) {
                        lineRefs.current.set(lineNumber, el);
                      } else {
                        lineRefs.current.delete(lineNumber);
                      }
                    }}
                    data-line-number={lineNumber}
                    data-coverage-status={info.status}
                    aria-label={getGutterAriaLabel(
                      lineNumber,
                      info.status,
                      info.hitCount,
                      firstPartial?.missedSummary,
                    )}
                    className={`${getLineRowClasses(info.status, isActiveGap)} ${
                      isFlashed ? "code-line-flash" : ""
                    }`}
                  >
                    {/* Accessible Shape/Icon Coverage Gutter */}
                    <td className="w-7 select-none px-1.5 text-center align-top">
                      {info.status === "partial-branch" ? (
                        <span
                          title={firstPartial?.missedSummary ?? "Partial branch"}
                          className="mt-1 inline-flex h-4 w-4 items-center justify-center rounded-sm bg-amber-500/20 text-amber-300"
                        >
                          <GitBranch className="h-3 w-3" aria-hidden="true" />
                        </span>
                      ) : info.status === "uncovered" ? (
                        <span
                          title="Uncovered line (0 hits)"
                          className="mt-1 inline-flex h-4 w-4 items-center justify-center rounded-sm border border-rose-500/50 bg-rose-500/15 text-rose-300"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </span>
                      ) : info.status === "covered" ? (
                        <span
                          title={
                            info.hitCount !== null
                              ? `Covered (${info.hitCount} hits)`
                              : "Covered line"
                          }
                          className="mt-1 inline-flex h-4 w-4 items-center justify-center text-emerald-400/80"
                        >
                          <Check className="h-2.5 w-2.5" aria-hidden="true" />
                        </span>
                      ) : (
                        <span className="inline-block h-4 w-4" aria-hidden="true" />
                      )}
                    </td>

                    {/* Line Number */}
                    <td className="w-12 select-none pr-3 text-right align-top text-[11px] text-slate-600">
                      {lineNumber}
                    </td>

                    {/* Hit Count Column */}
                    <td className="w-10 select-none pr-2 text-right align-top text-[10px] text-slate-500">
                      {info.hitCount !== null ? `${info.hitCount}×` : ""}
                    </td>

                    {/* Code Content + Inline Partial Branch Callout */}
                    <td className="whitespace-pre pr-4 align-top">
                      <span>
                        {tokens.length === 0
                          ? "\u200B"
                          : tokens.map((tok) => (
                              <span
                                key={`${lineNumber}:${tok.offset ?? 0}:${tok.kind}`}
                                className={`tok-${tok.kind}`}
                              >
                                {tok.text}
                              </span>
                            ))}
                      </span>
                      {info.partialBranches.map((pb) => (
                        <span
                          key={pb.branch.id}
                          className="ml-3 inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 align-middle font-sans text-[10.5px] font-medium text-amber-200 whitespace-nowrap"
                        >
                          <GitBranch className="h-2.5 w-2.5 text-amber-300" aria-hidden="true" />
                          {pb.missedSummary}
                        </span>
                      ))}
                      {info.survivingMutants.map((mutant) => (
                        <span
                          key={mutant.id}
                          className="ml-3 inline-flex items-center gap-1 rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 align-middle font-sans text-[10.5px] font-medium text-rose-200 whitespace-nowrap"
                        >
                          Mutant survived: {mutant.mutatorName}
                        </span>
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Right Pane: Inspector Sidebar */}
        {sidebarOpen ? (
          <aside
            aria-label="File coverage details and linked tests"
            className="flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-[#1f2837] bg-[#10151f] p-4 lg:border-t-0 lg:border-l"
          >
            {/* Coverage Breakdown */}
            <section className="rounded-lg border border-[#1f2837] bg-[#141a25] p-3.5">
              <h3 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                Coverage Breakdown
              </h3>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <div className="text-[11px] text-slate-500">Branch Coverage</div>
                  <div
                    className={`font-mono text-xl font-semibold ${
                      file.totalBranches === 0
                        ? "text-slate-400"
                        : coverageTextClass(file.branchCoveragePct)
                    }`}
                  >
                    {file.totalBranches === 0 ? "—" : formatPercent(file.branchCoveragePct)}
                  </div>
                  <div className="font-mono text-[10px] text-slate-500">
                    {file.coveredBranches}/{file.totalBranches} arms
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Line Coverage</div>
                  <div
                    className={`font-mono text-xl font-semibold ${coverageTextClass(file.lineCoveragePct)}`}
                  >
                    {formatPercent(file.lineCoveragePct)}
                  </div>
                  <div className="font-mono text-[10px] text-slate-500">
                    {file.coveredLines.length}/{file.totalLines} lines
                  </div>
                </div>
              </div>

              <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-[#1f2837] pt-3 text-center">
                <div>
                  <dt className="text-[10px] text-slate-500 uppercase">Missed</dt>
                  <dd className="font-mono text-xs font-medium text-amber-300">
                    {uncoveredBranchCount} br
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] text-slate-500 uppercase">Churn</dt>
                  <dd className="inline-flex items-center justify-center gap-0.5 font-mono text-xs font-medium text-slate-200">
                    <GitCommitHorizontal className="h-3 w-3 text-slate-500" aria-hidden="true" />
                    {file.commits90d}
                  </dd>
                </div>
                <div>
                  <dt className="text-[10px] text-slate-500 uppercase">Risk</dt>
                  <dd className="font-mono text-xs font-medium text-slate-200">
                    {formatScore(file.riskScore)}
                  </dd>
                </div>
              </dl>
            </section>

            {/* Linked Test Files */}
            <section className="rounded-lg border border-[#1f2837] bg-[#141a25] p-3.5">
              <div className="flex items-center justify-between">
                <h3 className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  <FlaskConical className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                  Linked Test Files
                </h3>
                <span className="font-mono text-[10px] text-slate-500">
                  {file.linkedTestFiles.length}
                </span>
              </div>
              {file.linkedTestFiles.length === 0 ? (
                <p className="mt-2.5 text-xs text-slate-500">
                  No matching test files detected for this source file.
                </p>
              ) : (
                <ul className="mt-2.5 space-y-1.5">
                  {file.linkedTestFiles.map((testPath) => (
                    <li
                      key={testPath}
                      className="rounded border border-[#232e40] bg-[#0e131c] px-2.5 py-1.5 font-mono text-[11px] break-all text-slate-200"
                    >
                      {testPath}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Coverage Gaps Quick Jump */}
            <section className="rounded-lg border border-[#1f2837] bg-[#141a25] p-3.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  Coverage Gaps
                </h3>
                <span className="font-mono text-[10px] text-slate-500">
                  {partialBranchCount} partial · {file.uncoveredLines.length} uncov
                </span>
              </div>
              {gapTargets.length === 0 ? (
                <p className="mt-2.5 text-xs text-emerald-300">
                  All tracked lines and branches are covered.
                </p>
              ) : (
                <ul className="mt-2.5 max-h-48 space-y-1 overflow-y-auto pr-1">
                  {gapTargets.map((target, index) => {
                    const isActive = index === activeGapIndex;
                    return (
                      <li key={`${target.kind}-${target.lineNumber}`}>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveGapIndex(index);
                            scrollToLine(target.lineNumber);
                          }}
                          className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            isActive
                              ? "border-sky-400/50 bg-sky-500/15 text-sky-100"
                              : "border-transparent bg-[#0e131c] text-slate-300 hover:border-[#2a364a] hover:bg-[#171e2b]"
                          }`}
                        >
                          {target.kind === "partial-branch" ? (
                            <GitBranch
                              className="mt-0.5 h-3 w-3 shrink-0 text-amber-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <X
                              className="mt-0.5 h-3 w-3 shrink-0 text-rose-400"
                              aria-hidden="true"
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="font-mono text-[10px] text-slate-500">
                              L{target.lineNumber}
                              {target.endLineNumber > target.lineNumber
                                ? `–${target.endLineNumber}`
                                : ""}
                            </span>{" "}
                            <span className="text-slate-200">{target.label}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* Advisory Panel Slot (expanded in T14) */}
            <section
              data-testid="advisory-panel-slot"
              className="rounded-lg border border-dashed border-[#2a364a] bg-[#0e131c]/70 p-3.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  <Sparkles className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  Advisories
                </h3>
                <span className="font-mono text-[10px] text-slate-500">
                  {file.advisories.length}
                </span>
              </div>
              {file.advisories.length === 0 ? (
                <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                  Deterministic AST &amp; risk-ranked testing advisories will appear here when
                  available.
                </p>
              ) : (
                <ul className="mt-2.5 space-y-2">
                  {file.advisories.map((advisory) => (
                    <li
                      key={advisory.id}
                      className="rounded-md border border-[#232e40] bg-[#141a25] p-2.5 text-[11px]"
                    >
                      <div className="font-medium text-slate-100">{advisory.title}</div>
                      <p className="mt-1 text-slate-400">{advisory.remediationHint}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        ) : null}
      </div>
    </div>
  );
}
