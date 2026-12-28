import type { AdvisoryItem, FileAnalysisRecord } from "@ata/shared";
import {
  Bug,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Copy,
  Download,
  ExternalLink,
  FlaskConical,
  Info,
  Loader2,
  ShieldAlert,
  Sparkles,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildEditorUri,
  buildTestRunCommand,
  type EditorScheme,
  formatPathLineRef,
  getEditorLabel,
} from "../lib/editor";
import { tryCopyToClipboard } from "../lib/export-utils";
import { formatLineRange, getSeverityPillClass, groupAdvisoriesByCategory } from "../lib/risk";

export interface AdvisoryPanelProps {
  file: FileAnalysisRecord;
  workspacePath?: string;
  editorScheme?: EditorScheme;
  onNotify?: (tone: "success" | "error" | "info", message: string) => void;
  activeRange?: { startLine: number; endLine: number } | null;
  onSelectAdvisory: (advisory: AdvisoryItem) => void;
  /** File-level Markdown checklist export callback (T15). */
  onExportChecklist?: () => void;
  isExportingChecklist?: boolean;
  /** File-level (or symbol-level) coding agent prompt copy callback (T15). */
  onCopyAgentPrompt?: (symbolId?: string) => void;
  isCopyingPrompt?: boolean;
  isPromptCopied?: boolean;
  /** Single-file mutation audit callback (T17). */
  onRunMutationAudit?: () => void;
  isRunningMutationAudit?: boolean;
  /** Non-fatal notice shown when single-file mutation tooling is unavailable. */
  mutationNotice?: string | null;
  onDismissMutationNotice?: () => void;
  /**
   * Optional full action bar override rendered at the top of the Advisory Panel.
   */
  headerActions?: ReactNode;
}

interface ActionBarProps {
  onExportChecklist?: () => void;
  isExportingChecklist?: boolean;
  onCopyAgentPrompt?: (symbolId?: string) => void;
  isCopyingPrompt?: boolean;
  isPromptCopied?: boolean;
  onRunMutationAudit?: () => void;
  isRunningMutationAudit?: boolean;
}

function DefaultActionBarSlot({
  onExportChecklist,
  isExportingChecklist = false,
  onCopyAgentPrompt,
  isCopyingPrompt = false,
  isPromptCopied = false,
  onRunMutationAudit,
  isRunningMutationAudit = false,
}: ActionBarProps) {
  return (
    <div
      data-testid="advisory-action-bar"
      className="flex flex-wrap items-center gap-1.5 border-b border-[#1f2837] bg-[#0e131c] px-3 py-2"
    >
      <button
        type="button"
        onClick={onExportChecklist}
        disabled={!onExportChecklist || isExportingChecklist}
        title={
          onExportChecklist
            ? "Export Markdown review checklist for this file"
            : "Export Review Checklist (Markdown) — available in T15"
        }
        className={`inline-flex items-center gap-1 rounded border border-[#232e40] bg-[#141a25] px-2 py-1 text-[10.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
          onExportChecklist
            ? "text-slate-200 hover:border-slate-500 hover:bg-[#1b2231] disabled:cursor-not-allowed disabled:opacity-60"
            : "text-slate-400 opacity-65 disabled:cursor-not-allowed"
        }`}
      >
        {isExportingChecklist ? (
          <Loader2 className="h-3 w-3 animate-spin text-sky-400" aria-hidden="true" />
        ) : (
          <Download className="h-3 w-3" aria-hidden="true" />
        )}
        Export Checklist
      </button>
      <button
        type="button"
        onClick={onCopyAgentPrompt ? () => onCopyAgentPrompt() : undefined}
        disabled={!onCopyAgentPrompt || isCopyingPrompt}
        title={
          onCopyAgentPrompt
            ? "Copy targeted coding-agent prompt for this file"
            : "Copy Targeted Coding Agent Prompt — available in T15"
        }
        className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[10.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
          isPromptCopied
            ? "border-emerald-500/45 bg-emerald-500/15 text-emerald-200"
            : onCopyAgentPrompt
              ? "border-sky-500/40 bg-sky-500/12 text-sky-100 hover:border-sky-400/65 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-60"
              : "border-[#232e40] bg-[#141a25] text-slate-400 opacity-65 disabled:cursor-not-allowed"
        }`}
      >
        {isCopyingPrompt ? (
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        ) : isPromptCopied ? (
          <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
        ) : (
          <ClipboardCopy className="h-3 w-3" aria-hidden="true" />
        )}
        {isPromptCopied ? "Copied!" : "Copy Agent Prompt"}
      </button>
      <button
        type="button"
        onClick={onRunMutationAudit}
        disabled={!onRunMutationAudit || isRunningMutationAudit}
        title={
          onRunMutationAudit
            ? "Run single-file Stryker mutation audit"
            : "Run single-file Stryker mutation audit — unavailable"
        }
        className={`inline-flex items-center gap-1 rounded border border-[#232e40] bg-[#141a25] px-2 py-1 text-[10.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
          onRunMutationAudit
            ? "text-slate-200 hover:border-slate-500 hover:bg-[#1b2231] disabled:cursor-not-allowed disabled:opacity-60"
            : "text-slate-400 opacity-65 disabled:cursor-not-allowed"
        }`}
      >
        {isRunningMutationAudit ? (
          <Loader2 className="h-3 w-3 animate-spin text-fuchsia-300" aria-hidden="true" />
        ) : (
          <Zap className="h-3 w-3" aria-hidden="true" />
        )}
        {isRunningMutationAudit ? "Running Audit…" : "Run Mutation Audit"}
      </button>
    </div>
  );
}

export function AdvisoryPanel({
  file,
  workspacePath,
  editorScheme = "vscode",
  onNotify,
  activeRange = null,
  onSelectAdvisory,
  onExportChecklist,
  isExportingChecklist = false,
  onCopyAgentPrompt,
  isCopyingPrompt = false,
  isPromptCopied = false,
  onRunMutationAudit,
  isRunningMutationAudit = false,
  mutationNotice = null,
  onDismissMutationNotice,
  headerActions,
}: AdvisoryPanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const copyText = useCallback(
    async (key: string, text: string, successMessage: string) => {
      const ok = await tryCopyToClipboard(text);
      if (ok) {
        setCopiedKey(key);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1500);
      }
      onNotify?.(ok ? "success" : "error", ok ? successMessage : "Unable to access clipboard.");
    },
    [onNotify],
  );

  const groups = useMemo(() => groupAdvisoriesByCategory(file.advisories), [file.advisories]);
  const isCleanControl = file.riskScore === 0 && file.advisories.length === 0;

  return (
    <section
      aria-label="Grouped advisory panel"
      data-testid="advisory-panel"
      className="flex shrink-0 flex-col overflow-hidden rounded-lg border border-[#1f2837] bg-[#141a25]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#1f2837] px-3.5 py-2.5">
        <h3 className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-slate-300 uppercase">
          <Sparkles className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          Advisory Panel
        </h3>
        <span
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
            file.advisories.length > 0
              ? "border-amber-500/40 bg-amber-500/12 text-amber-200"
              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {file.advisories.length} {file.advisories.length === 1 ? "item" : "items"}
        </span>
      </div>

      {/* Action Bar Slot (T15 Export/Prompt + T17 Mutation Audit) */}
      {headerActions ? (
        <div
          data-testid="advisory-action-bar"
          className="border-b border-[#1f2837] bg-[#0e131c] px-3 py-2"
        >
          {headerActions}
        </div>
      ) : (
        <DefaultActionBarSlot
          onExportChecklist={onExportChecklist}
          isExportingChecklist={isExportingChecklist}
          onCopyAgentPrompt={onCopyAgentPrompt}
          isCopyingPrompt={isCopyingPrompt}
          isPromptCopied={isPromptCopied}
          onRunMutationAudit={onRunMutationAudit}
          isRunningMutationAudit={isRunningMutationAudit}
        />
      )}

      {/* Non-fatal mutation audit setup notice */}
      {mutationNotice ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="mutation-unavailable-banner"
          className="flex items-start gap-2 border-b border-amber-500/30 bg-amber-500/[0.08] px-3.5 py-2.5 text-[11px] text-amber-100"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="font-semibold text-amber-200">Mutation Audit Unavailable</div>
            <p className="break-words font-mono text-[10.5px] leading-relaxed text-amber-100/90">
              {mutationNotice}
            </p>
          </div>
          {onDismissMutationNotice ? (
            <button
              type="button"
              onClick={onDismissMutationNotice}
              aria-label="Dismiss mutation audit notice"
              className="rounded p-0.5 text-amber-300/80 transition hover:bg-amber-500/20 hover:text-amber-100"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Linked Test Files with Copyable Relative Paths */}
      <div className="border-b border-[#1f2837] bg-[#111722] px-3.5 py-2.5">
        <div className="flex items-center justify-between">
          <h4 className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold tracking-wider text-slate-400 uppercase">
            <FlaskConical className="h-3 w-3 text-sky-400" aria-hidden="true" />
            Linked Test Files
          </h4>
          <span className="font-mono text-[10px] text-slate-500">
            {file.linkedTestFiles.length}
          </span>
        </div>

        {file.linkedTestFiles.length === 0 ? (
          <p className="mt-1.5 text-[11px] text-slate-500">
            No matching test files detected for this source file.
          </p>
        ) : (
          <ul className="mt-2 space-y-1">
            {file.linkedTestFiles.map((testPath) => {
              const runCommand = buildTestRunCommand(testPath, file.ecosystem);
              const isPathCopied = copiedKey === `path:${testPath}`;
              const isCmdCopied = copiedKey === `cmd:${testPath}`;
              return (
                <li
                  key={testPath}
                  className="flex items-center gap-1 rounded border border-[#232e40] bg-[#0e131c] px-2 py-1"
                >
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-slate-200"
                    title={testPath}
                  >
                    {testPath}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(`path:${testPath}`, testPath, `Copied path ${testPath}`)
                    }
                    aria-label={isPathCopied ? `Copied ${testPath}` : `Copy path ${testPath}`}
                    title={isPathCopied ? "Copied!" : "Copy relative path"}
                    className="inline-flex min-h-[24px] min-w-[24px] shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    {isPathCopied ? (
                      <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(`cmd:${testPath}`, runCommand, `Copied command: ${runCommand}`)
                    }
                    aria-label={
                      isCmdCopied
                        ? `Copied run command for ${testPath}`
                        : `Copy run command for ${testPath}`
                    }
                    title={isCmdCopied ? "Copied!" : `Copy test command: ${runCommand}`}
                    className="inline-flex min-h-[24px] min-w-[24px] shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    {isCmdCopied ? (
                      <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                    ) : (
                      <Terminal className="h-3 w-3" aria-hidden="true" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Grouped Advisory Checklist */}
      <div className="p-3.5">
        {isCleanControl ? (
          <div
            data-testid="advisory-empty-state"
            className="flex flex-col items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] px-4 py-6 text-center"
          >
            <CheckCircle2 className="h-5 w-5 text-emerald-400" aria-hidden="true" />
            <div className="text-xs font-semibold text-emerald-200">No testing gaps detected</div>
            <p className="text-[11px] text-emerald-200/75">
              100% covered control — risk score is 0.0 with no actionable advisories.
            </p>
          </div>
        ) : file.advisories.length === 0 ? (
          <div
            data-testid="advisory-empty-state"
            className="flex flex-col items-center gap-1.5 rounded-lg border border-[#232e40] bg-[#0e131c] px-4 py-5 text-center"
          >
            <ShieldAlert className="h-4 w-4 text-slate-500" aria-hidden="true" />
            <div className="text-xs font-medium text-slate-300">No advisories generated</div>
            <p className="text-[11px] text-slate-500">
              Deterministic AST rules produced no findings for this file.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {groups.map((group) => (
              <div
                key={group.meta.category}
                data-testid={`advisory-group-${group.meta.category}`}
                className="space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${group.meta.pillClass}`}
                  >
                    {group.meta.category === "surviving-mutant" ? (
                      <Bug className="h-3 w-3 text-rose-300" aria-hidden="true" />
                    ) : (
                      <span
                        aria-hidden="true"
                        className={`h-1.5 w-1.5 rounded-full ${group.meta.dotClass}`}
                      />
                    )}
                    {group.meta.label}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">{group.items.length}</span>
                </div>

                <ul className="space-y-2">
                  {group.items.map((advisory) => {
                    const isActive =
                      activeRange !== null &&
                      activeRange.startLine === advisory.startLine &&
                      activeRange.endLine === advisory.endLine;
                    const rangeLabel = formatLineRange(advisory.startLine, advisory.endLine);
                    const advisoryRef = formatPathLineRef(advisory.filePath, advisory.startLine);
                    const isRefCopied = copiedKey === `ref:${advisory.id}`;
                    const advisoryEditorUri = buildEditorUri({
                      scheme: editorScheme,
                      workspacePath,
                      filePath: advisory.filePath,
                      line: advisory.startLine,
                    });
                    const editorLabel = getEditorLabel(editorScheme);

                    return (
                      <li key={advisory.id}>
                        <div
                          className={`flex items-start gap-1.5 rounded-md border p-2.5 transition ${
                            isActive
                              ? "border-sky-400/60 bg-sky-500/12 shadow-sm shadow-sky-900/30"
                              : "border-[#232e40] bg-[#0e131c] hover:border-[#34445c] hover:bg-[#151d2b]"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectAdvisory(advisory)}
                            aria-label={`Jump to ${rangeLabel}: ${advisory.title}`}
                            className="flex min-w-0 flex-1 flex-col gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded border border-slate-700/80 bg-slate-900/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300">
                                {rangeLabel}
                              </span>
                              <span
                                className={`rounded border px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wide uppercase ${getSeverityPillClass(
                                  advisory.severity,
                                )}`}
                              >
                                {advisory.severity}
                              </span>
                              {advisory.symbolName ? (
                                <span className="truncate font-mono text-[10px] text-slate-400">
                                  {advisory.symbolName}
                                </span>
                              ) : null}
                            </div>

                            <div className="text-[11.5px] font-medium leading-snug text-slate-100">
                              {advisory.title}
                            </div>

                            <p className="text-[11px] leading-relaxed text-slate-400">
                              {advisory.remediationHint}
                            </p>
                          </button>

                          <div className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                void copyText(
                                  `ref:${advisory.id}`,
                                  advisoryRef,
                                  `Copied ${advisoryRef}`,
                                )
                              }
                              aria-label={
                                isRefCopied ? `Copied ${advisoryRef}` : `Copy ${advisoryRef}`
                              }
                              title={isRefCopied ? "Copied!" : `Copy ${advisoryRef}`}
                              className="inline-flex min-h-[24px] min-w-[24px] items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                            >
                              {isRefCopied ? (
                                <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                              ) : (
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              )}
                            </button>
                            {advisoryEditorUri ? (
                              <a
                                href={advisoryEditorUri}
                                aria-label={`Open ${advisoryRef} in ${editorLabel}`}
                                title={`Open ${advisoryRef} in ${editorLabel}`}
                                className="inline-flex min-h-[24px] min-w-[24px] items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                              >
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
