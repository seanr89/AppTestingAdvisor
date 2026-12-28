import type { AdvisoryItem, FileDetailResponse, SurvivingMutant } from "@ata/shared";
import {
  AlertTriangle,
  ArrowLeft,
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildLineCoverageMap,
  computeGapTargets,
  formatMutantInlineLabel,
  formatPercent,
  formatRelativeMtime,
  formatScore,
  getUncoveredBranchCount,
  type LineCoverageAnnotation,
  type LineCoverageStatus,
  splitPathDirAndName,
} from "../lib/coverage";
import {
  buildEditorUri,
  EDITOR_SCHEMES,
  type EditorScheme,
  formatPathLineRef,
  getEditorLabel,
  getStoredEditorScheme,
  setStoredEditorScheme,
} from "../lib/editor";
import { tryCopyToClipboard } from "../lib/export-utils";
import { formatLineRange } from "../lib/risk";
import { tokenizeSource } from "../lib/syntax-highlight";
import { AdvisoryPanel } from "./AdvisoryPanel";
import { coverageTextClass, EcosystemBadge } from "./Badges";
import { RiskBreakdownPopover } from "./RiskBreakdownPopover";

export interface SourceInspectorProps {
  detail: FileDetailResponse | null;
  isLoading: boolean;
  error: string | null;
  onBack: () => void;
  /** Absolute workspace root path used to build Open in Editor URIs. */
  workspacePath?: string;
  /** Optional toast/status notification callback for inline actions. */
  onNotify?: (tone: "success" | "error" | "info", message: string) => void;
  /** File-level Markdown checklist export callback (T15). */
  onExportChecklist?: () => void;
  isExportingChecklist?: boolean;
  /** File-level or symbol-level coding agent prompt copy callback (T15). */
  onCopyAgentPrompt?: (symbolId?: string) => void;
  isCopyingPrompt?: boolean;
  copiedPromptSymbolId?: string | null;
  /** Single-file mutation audit callback (T17). */
  onRunMutationAudit?: () => void;
  isRunningMutationAudit?: boolean;
  /** Non-fatal notice shown when single-file mutation tooling is unavailable. */
  mutationNotice?: string | null;
  onDismissMutationNotice?: () => void;
  /** Optional action bar override for the Advisory Panel. */
  advisoryHeaderActions?: ReactNode;
}

function getLineRowClasses(
  status: LineCoverageStatus,
  hasSurvivingMutant: boolean,
  isHighlighted: boolean,
  isRangeStart: boolean,
  isRangeEnd: boolean,
): string {
  const rangeEdges = isHighlighted
    ? `${isRangeStart ? "border-t border-t-sky-400/50" : ""} ${isRangeEnd ? "border-b border-b-sky-400/50" : ""}`
    : "";
  const highlight = isHighlighted ? `bg-sky-500/[0.12] ${rangeEdges}` : "";
  if (hasSurvivingMutant && status !== "uncovered") {
    return `border-l-[3px] border-l-fuchsia-400 ${
      isHighlighted ? `bg-fuchsia-500/[0.16] ${rangeEdges}` : "bg-fuchsia-500/[0.08]"
    }`;
  }
  switch (status) {
    case "uncovered":
      return `border-l-[3px] border-l-rose-500 ${isHighlighted ? `bg-rose-500/[0.14] ${rangeEdges}` : "bg-rose-500/[0.08]"}`;
    case "partial-branch":
      return `border-l-[3px] border-l-amber-400 ${isHighlighted ? `bg-amber-500/[0.15] ${rangeEdges}` : "bg-amber-500/[0.09]"}`;
    case "covered":
      return `border-l-[3px] border-l-emerald-500/45 ${isHighlighted ? highlight : "bg-transparent hover:bg-slate-800/30"}`;
    default:
      return `border-l-[3px] border-l-transparent ${isHighlighted ? highlight : "bg-transparent hover:bg-slate-800/20"}`;
  }
}

function getGutterAriaLabel(
  lineNumber: number,
  status: LineCoverageStatus,
  hitCount: number | null,
  inCurrentDiff: boolean,
  survivingMutants: readonly SurvivingMutant[],
  partialSummary?: string,
): string {
  const hitsSuffix = hitCount !== null ? `, ${hitCount} hits` : "";
  const diffSuffix = inCurrentDiff ? ", modified in current diff" : "";
  const mutantSuffix =
    survivingMutants.length > 0
      ? `, ${survivingMutants.length} surviving ${survivingMutants.length === 1 ? "mutant" : "mutants"} (${survivingMutants.map(formatMutantInlineLabel).join("; ")})`
      : "";
  if (status === "partial-branch") {
    return `Line ${lineNumber}: partial branch${partialSummary ? ` — ${partialSummary}` : ""}${hitsSuffix}${diffSuffix}${mutantSuffix}`;
  }
  if (status === "uncovered") {
    return `Line ${lineNumber}: uncovered${hitsSuffix}${diffSuffix}${mutantSuffix}`;
  }
  if (status === "covered") {
    return `Line ${lineNumber}: covered${hitsSuffix}${diffSuffix}${mutantSuffix}`;
  }
  return `Line ${lineNumber}: non-executable${diffSuffix}${mutantSuffix}`;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

export function SourceInspector({
  detail,
  isLoading,
  error,
  onBack,
  workspacePath,
  onNotify,
  onExportChecklist,
  isExportingChecklist = false,
  onCopyAgentPrompt,
  isCopyingPrompt = false,
  copiedPromptSymbolId = null,
  onRunMutationAudit,
  isRunningMutationAudit = false,
  mutationNotice = null,
  onDismissMutationNotice,
  advisoryHeaderActions,
}: SourceInspectorProps) {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [editorScheme, setEditorScheme] = useState<EditorScheme>(() => getStoredEditorScheme());
  const [selectedLine, setSelectedLine] = useState<number | null>(null);
  const [copiedLineNumber, setCopiedLineNumber] = useState<number | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ message: string; ok: boolean } | null>(null);
  const [activeGapIndex, setActiveGapIndex] = useState<number>(-1);
  const [activeAdvisoryRange, setActiveAdvisoryRange] = useState<{
    startLine: number;
    endLine: number;
  } | null>(null);
  const [flashedRange, setFlashedRange] = useState<{
    startLine: number;
    endLine: number;
  } | null>(null);
  const lineRefs = useRef<Map<number, HTMLTableRowElement>>(new Map());
  const flashTimeoutRef = useRef<number | null>(null);
  const copyTimeoutRef = useRef<number | null>(null);
  const lastAnnouncementRef = useRef<string>("");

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

  const sortedSymbols = useMemo(() => {
    if (!file) {
      return [];
    }
    return [...file.symbols].sort((a, b) => {
      if (b.riskScore !== a.riskScore) {
        return b.riskScore - a.riskScore;
      }
      return a.startLine - b.startLine;
    });
  }, [file]);

  useEffect(() => {
    return () => {
      if (flashTimeoutRef.current !== null) {
        window.clearTimeout(flashTimeoutRef.current);
      }
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleChangeEditorScheme = useCallback((next: EditorScheme) => {
    setEditorScheme(next);
    setStoredEditorScheme(next);
  }, []);

  const handleCopyLineRef = useCallback(
    async (lineNumber: number) => {
      if (!file) {
        return;
      }
      setSelectedLine(lineNumber);
      const ref = formatPathLineRef(file.path, lineNumber);
      const ok = await tryCopyToClipboard(ref);
      let message = ok ? `Copied ${ref}` : "Copy failed";
      if (message === lastAnnouncementRef.current) {
        message += "\u00A0";
      }
      lastAnnouncementRef.current = message;
      if (copyTimeoutRef.current !== null) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      setCopiedLineNumber(ok ? lineNumber : null);
      setCopyFeedback({ message, ok });
      onNotify?.(ok ? "success" : "error", ok ? `Copied ${ref}` : "Unable to access clipboard.");
      copyTimeoutRef.current = window.setTimeout(() => {
        setCopiedLineNumber((prev) => (prev === lineNumber ? null : prev));
        setCopyFeedback(null);
      }, 1800);
    },
    [file, onNotify],
  );

  const scrollToRange = useCallback((startLine: number, endLine: number) => {
    const row = lineRefs.current.get(startLine);
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setFlashedRange({ startLine, endLine });
    if (flashTimeoutRef.current !== null) {
      window.clearTimeout(flashTimeoutRef.current);
    }
    flashTimeoutRef.current = window.setTimeout(() => {
      setFlashedRange((prev) =>
        prev && prev.startLine === startLine && prev.endLine === endLine ? null : prev,
      );
    }, 1100);
  }, []);

  const handleSelectAdvisory = useCallback(
    (advisory: AdvisoryItem) => {
      setActiveGapIndex(-1);
      const range = {
        startLine: advisory.startLine,
        endLine: Math.max(advisory.startLine, advisory.endLine),
      };
      setActiveAdvisoryRange(range);
      scrollToRange(range.startLine, range.endLine);
    },
    [scrollToRange],
  );

  const jumpToGap = useCallback(
    (delta: 1 | -1) => {
      if (gapTargets.length === 0) {
        return;
      }
      setActiveAdvisoryRange(null);
      setActiveGapIndex((prev) => {
        const nextIndex =
          prev === -1
            ? delta === 1
              ? 0
              : gapTargets.length - 1
            : (prev + delta + gapTargets.length) % gapTargets.length;
        const target = gapTargets[nextIndex];
        if (target) {
          scrollToRange(target.lineNumber, target.endLineNumber);
        }
        return nextIndex;
      });
    },
    [gapTargets, scrollToRange],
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

  const activeGapTarget = activeGapIndex >= 0 ? (gapTargets[activeGapIndex] ?? null) : null;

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
  const hasDiffLines = file.changedLinesInDiff.length > 0;
  const survivingMutantCount = file.survivingMutants.filter(
    (m) => m.status === "Survived" || m.status === "NoCoverage",
  ).length;
  const hasSurvivingMutants = survivingMutantCount > 0;
  const activeEditorLine =
    activeAdvisoryRange?.startLine ?? activeGapTarget?.lineNumber ?? selectedLine ?? 1;
  const headerEditorUri = buildEditorUri({
    scheme: editorScheme,
    workspacePath,
    filePath: file.path,
    line: activeEditorLine,
  });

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
            {file.inCurrentDiff ? (
              <span className="inline-flex shrink-0 items-center rounded border border-sky-400/45 bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-200">
                In Diff{hasDiffLines ? ` (${file.changedLinesInDiff.length})` : ""}
              </span>
            ) : null}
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

          {headerEditorUri ? (
            <div
              data-testid="open-in-editor-control"
              className="flex items-center overflow-hidden rounded-md border border-[#2a364a] bg-[#0b0e14] p-0.5"
            >
              <a
                href={headerEditorUri}
                aria-label={`Open ${file.path}:${activeEditorLine} in ${getEditorLabel(editorScheme)}`}
                title={`Open ${file.path}:${activeEditorLine} in ${getEditorLabel(editorScheme)}`}
                className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11px] font-medium text-slate-200 transition hover:bg-slate-800 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="hidden md:inline">Open in Editor</span>
              </a>
              <select
                aria-label="Editor scheme"
                value={editorScheme}
                onChange={(e) => handleChangeEditorScheme(e.target.value as EditorScheme)}
                className="h-6 rounded border-l border-[#2a364a] bg-[#161c28] px-1.5 text-[10.5px] text-slate-300 transition hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                {EDITOR_SCHEMES.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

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
          {hasDiffLines ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-1 rounded-full bg-sky-400/85"
              />
              Git diff line
            </span>
          ) : null}
          {hasSurvivingMutants ? (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-fuchsia-400/50 bg-fuchsia-500/15 text-fuchsia-300">
                <Bug className="h-2.5 w-2.5" aria-hidden="true" />
              </span>
              Surviving mutant ({survivingMutantCount})
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          <span
            role="status"
            aria-live="polite"
            data-testid="source-copy-status"
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] transition-opacity ${
              copyFeedback
                ? copyFeedback.ok
                  ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-200 opacity-100"
                  : "border-rose-500/40 bg-rose-500/12 text-rose-200 opacity-100"
                : "border-transparent opacity-0"
            }`}
          >
            {copyFeedback?.message ?? ""}
          </span>
          <span className="hidden font-mono text-[10px] text-slate-500 sm:inline">
            Shortcuts: <kbd className="rounded border border-slate-700 px-1 py-0.25">j</kbd> next
            gap · <kbd className="rounded border border-slate-700 px-1 py-0.25">k</kbd> prev gap ·{" "}
            <kbd className="rounded border border-slate-700 px-1 py-0.25">Esc</kbd> queue
          </span>
        </div>
      </div>

      {/* Split Panes */}
      <div
        className={`grid min-h-0 flex-1 ${
          sidebarOpen
            ? "grid-cols-1 lg:grid-cols-[1fr_380px] xl:grid-cols-[1fr_410px]"
            : "grid-cols-1"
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
                const isActiveGap =
                  activeGapTarget !== null &&
                  lineNumber >= activeGapTarget.lineNumber &&
                  lineNumber <= activeGapTarget.endLineNumber;
                const isActiveAdvisory =
                  activeAdvisoryRange !== null &&
                  lineNumber >= activeAdvisoryRange.startLine &&
                  lineNumber <= activeAdvisoryRange.endLine;
                const isHighlighted = isActiveGap || isActiveAdvisory;
                const isRangeStart =
                  (isActiveAdvisory && lineNumber === activeAdvisoryRange?.startLine) ||
                  (!isActiveAdvisory && isActiveGap && lineNumber === activeGapTarget?.lineNumber);
                const isRangeEnd =
                  (isActiveAdvisory && lineNumber === activeAdvisoryRange?.endLine) ||
                  (!isActiveAdvisory &&
                    isActiveGap &&
                    lineNumber === activeGapTarget?.endLineNumber);
                const isFlashed =
                  flashedRange !== null &&
                  lineNumber >= flashedRange.startLine &&
                  lineNumber <= flashedRange.endLine;

                const hasLineMutants = info.survivingMutants.length > 0;
                const firstMutant = info.survivingMutants[0];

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
                    data-in-diff={info.inCurrentDiff ? "true" : undefined}
                    data-surviving-mutant={hasLineMutants ? "true" : undefined}
                    data-highlighted={isHighlighted ? "true" : undefined}
                    aria-label={getGutterAriaLabel(
                      lineNumber,
                      info.status,
                      info.hitCount,
                      info.inCurrentDiff,
                      info.survivingMutants,
                      firstPartial?.missedSummary,
                    )}
                    className={`${getLineRowClasses(info.status, hasLineMutants, isHighlighted, isRangeStart, isRangeEnd)} ${
                      isFlashed ? "code-line-flash" : ""
                    }`}
                  >
                    {/* Subtle Blue Git Diff Bar */}
                    <td className="w-1 select-none p-0 align-stretch">
                      {info.inCurrentDiff ? (
                        <span
                          title="Modified in current Git diff"
                          aria-hidden="true"
                          className="block h-full min-h-[1.6em] w-1 bg-sky-400/85"
                        />
                      ) : null}
                    </td>

                    {/* Accessible Shape/Icon Coverage Gutter */}
                    <td className="w-7 select-none px-1.5 text-center align-top">
                      {hasLineMutants && firstMutant ? (
                        <span
                          data-testid={`mutant-gutter-line-${lineNumber}`}
                          title={`Surviving mutant: ${formatMutantInlineLabel(firstMutant)}`}
                          className="mt-1 inline-flex h-4 w-4 items-center justify-center rounded-sm border border-fuchsia-400/55 bg-fuchsia-500/20 text-fuchsia-200"
                        >
                          <Bug className="h-3 w-3" aria-hidden="true" />
                        </span>
                      ) : info.status === "partial-branch" ? (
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

                    {/* Line Number (click to copy path:line) */}
                    <td className="w-14 select-none pr-2 text-right align-top text-[11px]">
                      <button
                        type="button"
                        onClick={() => void handleCopyLineRef(lineNumber)}
                        data-copied={copiedLineNumber === lineNumber ? "true" : undefined}
                        aria-label={`Copy ${file.path}:${lineNumber}`}
                        title={
                          copiedLineNumber === lineNumber
                            ? `Copied ${file.path}:${lineNumber}`
                            : `Copy ${file.path}:${lineNumber}`
                        }
                        className={`inline-flex min-h-[24px] min-w-[2.5rem] items-center justify-end gap-1 rounded px-1 font-mono text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                          copiedLineNumber === lineNumber
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "text-slate-600 hover:bg-slate-800/70 hover:text-sky-300"
                        }`}
                      >
                        {copiedLineNumber === lineNumber ? (
                          <Check
                            className="h-2.5 w-2.5 shrink-0 text-emerald-400"
                            aria-hidden="true"
                          />
                        ) : null}
                        <span>{lineNumber}</span>
                      </button>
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
                          data-testid="mutant-inline-callout"
                          title={`${mutant.mutatorName} (${mutant.status})${mutant.description ? ` — ${mutant.description}` : ""}`}
                          className="ml-3 inline-flex items-center gap-1 rounded-full border border-fuchsia-400/45 bg-fuchsia-500/15 px-2 py-0.5 align-middle font-sans text-[10.5px] font-medium text-fuchsia-200 whitespace-nowrap"
                        >
                          <Bug className="h-2.5 w-2.5 text-fuchsia-300" aria-hidden="true" />
                          <span className="font-mono text-[10px]">
                            {formatMutantInlineLabel(mutant)}
                          </span>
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
            aria-label="File advisory panel and coverage details"
            className="flex min-h-0 flex-col gap-4 overflow-y-auto border-t border-[#1f2837] bg-[#10151f] p-4 lg:border-t-0 lg:border-l"
          >
            {/* Coverage Breakdown */}
            <section className="shrink-0 rounded-lg border border-[#1f2837] bg-[#141a25] p-3.5">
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
                  <dt className="text-[10px] text-slate-500 uppercase">Churn (90d)</dt>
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

            {/* Grouped Advisory Panel (T14/T15) with Action Bar & Copyable Linked Tests */}
            <AdvisoryPanel
              file={file}
              workspacePath={workspacePath}
              editorScheme={editorScheme}
              onNotify={onNotify}
              activeRange={activeAdvisoryRange}
              onSelectAdvisory={handleSelectAdvisory}
              onExportChecklist={onExportChecklist}
              isExportingChecklist={isExportingChecklist}
              onCopyAgentPrompt={onCopyAgentPrompt}
              isCopyingPrompt={isCopyingPrompt}
              isPromptCopied={copiedPromptSymbolId === "__file__"}
              onRunMutationAudit={onRunMutationAudit}
              isRunningMutationAudit={isRunningMutationAudit}
              mutationNotice={mutationNotice}
              onDismissMutationNotice={onDismissMutationNotice}
              headerActions={advisoryHeaderActions}
            />

            {/* Symbols & Risk Breakdown */}
            {sortedSymbols.length > 0 ? (
              <section
                aria-label="Symbols and risk breakdown"
                className="shrink-0 rounded-lg border border-[#1f2837] bg-[#141a25] p-3.5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                    Symbols &amp; Risk
                  </h3>
                  <span className="font-mono text-[10px] text-slate-500">
                    {sortedSymbols.length}
                  </span>
                </div>
                <ul className="mt-2.5 space-y-1.5">
                  {sortedSymbols.map((sym) => (
                    <li
                      key={sym.id}
                      className="flex items-center justify-between gap-2 rounded border border-[#232e40] bg-[#0e131c] px-2.5 py-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveGapIndex(-1);
                          setActiveAdvisoryRange({
                            startLine: sym.startLine,
                            endLine: sym.endLine,
                          });
                          scrollToRange(sym.startLine, sym.endLine);
                        }}
                        className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                      >
                        <div className="truncate font-mono text-[11px] font-medium text-slate-100">
                          {sym.name}
                        </div>
                        <div className="flex items-center gap-2 font-mono text-[10px] text-slate-500">
                          <span>{formatLineRange(sym.startLine, sym.endLine)}</span>
                          <span>CC {sym.cyclomaticComplexity}</span>
                          {sym.isExported || sym.visibility === "public" ? (
                            <span className="text-sky-400/80">public</span>
                          ) : null}
                        </div>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        {onCopyAgentPrompt ? (
                          <button
                            type="button"
                            onClick={() => onCopyAgentPrompt(sym.id)}
                            disabled={isCopyingPrompt}
                            aria-label={`Copy agent prompt for ${sym.name}`}
                            title={
                              copiedPromptSymbolId === sym.id
                                ? "Copied!"
                                : `Copy targeted agent prompt for ${sym.name}`
                            }
                            className={`inline-flex h-6 w-6 items-center justify-center rounded border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50 ${
                              copiedPromptSymbolId === sym.id
                                ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-300"
                                : "border-[#232e40] bg-[#141a25] text-slate-400 hover:border-sky-400/50 hover:text-sky-200"
                            }`}
                          >
                            {copiedPromptSymbolId === sym.id ? (
                              <Check className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <ClipboardCopy className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                        ) : null}
                        <RiskBreakdownPopover
                          score={sym.riskScore}
                          breakdown={sym.riskBreakdown}
                          subjectLabel={sym.name}
                          subjectHint={`${sym.visibility} ${sym.kind} · ${formatLineRange(sym.startLine, sym.endLine)}`}
                          ariaLabel={`Risk score ${sym.riskScore.toFixed(1)} for symbol ${sym.name}. View factor breakdown.`}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {/* Coverage Gaps Quick Jump */}
            <section className="shrink-0 rounded-lg border border-[#1f2837] bg-[#141a25] p-3.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                  Coverage Gaps
                </h3>
                <span className="font-mono text-[10px] text-slate-500">
                  {partialBranchCount} partial · {file.uncoveredLines.length} uncov
                  {hasSurvivingMutants ? ` · ${survivingMutantCount} mut` : ""}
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
                          data-gap-kind={target.kind}
                          onClick={() => {
                            setActiveAdvisoryRange(null);
                            setActiveGapIndex(index);
                            scrollToRange(target.lineNumber, target.endLineNumber);
                          }}
                          className={`flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-[11px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            isActive
                              ? "border-sky-400/50 bg-sky-500/15 text-sky-100"
                              : "border-transparent bg-[#0e131c] text-slate-300 hover:border-[#2a364a] hover:bg-[#171e2b]"
                          }`}
                        >
                          {target.kind === "surviving-mutant" ? (
                            <Bug
                              className="mt-0.5 h-3 w-3 shrink-0 text-fuchsia-400"
                              aria-hidden="true"
                            />
                          ) : target.kind === "partial-branch" ? (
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
          </aside>
        ) : null}
      </div>
    </div>
  );
}
