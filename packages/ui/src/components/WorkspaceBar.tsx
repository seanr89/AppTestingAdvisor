import type { DetectedRunnerCommand, Ecosystem, WorkspaceAnalysis } from "@ata/shared";
import {
  AlertTriangle,
  ChevronDown,
  Download,
  FolderOpen,
  GitBranch,
  GitCompare,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { EcosystemBadge } from "./Badges";
import { ReportDiagnosticsPopover } from "./ReportDiagnosticsPopover";

export interface CoverageRunOptions {
  ecosystem?: Ecosystem;
  projectPath?: string;
  command?: string;
}

export interface WorkspaceBarProps {
  analysis: WorkspaceAnalysis | null;
  diffOnly: boolean;
  isTogglingDiff?: boolean;
  isRefreshing: boolean;
  isExportingChecklist?: boolean;
  isStartingRun?: boolean;
  isRunActive?: boolean;
  runnerCommands?: readonly DetectedRunnerCommand[];
  onToggleDiffOnly: (nextDiffOnly: boolean) => void;
  onExportChecklist?: () => void;
  onRunCoverage?: (options?: CoverageRunOptions) => Promise<void> | void;
  onOpenPicker: () => void;
  onRefresh: () => void;
  onLogoClick: () => void;
}

function getCommandKey(cmd: DetectedRunnerCommand): string {
  return `${cmd.ecosystem}:${cmd.projectPath}:${cmd.label}`;
}

export function WorkspaceBar({
  analysis,
  diffOnly,
  isTogglingDiff = false,
  isRefreshing,
  isExportingChecklist = false,
  isStartingRun = false,
  isRunActive = false,
  runnerCommands = [],
  onToggleDiffOnly,
  onExportChecklist,
  onRunCoverage,
  onOpenPicker,
  onRefresh,
  onLogoClick,
}: WorkspaceBarProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isCustomMode, setIsCustomMode] = useState(false);
  const [customCommand, setCustomCommand] = useState("");
  const [customProjectPath, setCustomProjectPath] = useState(".");
  const [customError, setCustomError] = useState<string | null>(null);
  const [isSubmittingCustom, setIsSubmittingCustom] = useState(false);
  const [selectedCommandKey, setSelectedCommandKey] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);
  const prevWorkspacePathRef = useRef<string | null>(analysis?.workspacePath ?? null);

  const workspacePath = analysis?.workspacePath ?? null;

  useEffect(() => {
    if (prevWorkspacePathRef.current === workspacePath) {
      return;
    }
    prevWorkspacePathRef.current = workspacePath;
    setIsMenuOpen(false);
    setIsCustomMode(false);
    setCustomCommand("");
    setCustomProjectPath(".");
    setCustomError(null);
    setSelectedCommandKey(null);
  }, [workspacePath]);

  useEffect(() => {
    if (!isMenuOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (
        menuContainerRef.current &&
        event.target instanceof Node &&
        !menuContainerRef.current.contains(event.target)
      ) {
        setIsMenuOpen(false);
        setIsCustomMode(false);
        setCustomError(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsMenuOpen(false);
        setIsCustomMode(false);
        setCustomError(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isMenuOpen]);

  const selectedCommand = useMemo(() => {
    if (runnerCommands.length === 0) {
      return null;
    }
    if (selectedCommandKey) {
      const found = runnerCommands.find((cmd) => getCommandKey(cmd) === selectedCommandKey);
      if (found) {
        return found;
      }
    }
    return runnerCommands[0] ?? null;
  }, [runnerCommands, selectedCommandKey]);

  const projectPathOptions = useMemo(() => {
    const paths = new Set<string>(["."]);
    for (const cmd of runnerCommands) {
      if (cmd.projectPath && cmd.projectPath.length > 0) {
        paths.add(cmd.projectPath);
      }
    }
    return Array.from(paths);
  }, [runnerCommands]);

  const canFilterDiff =
    analysis !== null && (analysis.isGitRepo || analysis.summary.diffFileCount > 0 || diffOnly);

  const handlePrimaryRun = () => {
    if (!onRunCoverage) {
      return;
    }
    setIsMenuOpen(false);
    setIsCustomMode(false);
    setCustomError(null);
    if (selectedCommand) {
      void onRunCoverage({
        ecosystem: selectedCommand.ecosystem,
        projectPath: selectedCommand.projectPath,
      });
    } else {
      void onRunCoverage();
    }
  };

  const handleSelectDetectedCommand = (cmd: DetectedRunnerCommand) => {
    if (!onRunCoverage) {
      return;
    }
    setSelectedCommandKey(getCommandKey(cmd));
    setIsMenuOpen(false);
    setIsCustomMode(false);
    setCustomError(null);
    void onRunCoverage({
      ecosystem: cmd.ecosystem,
      projectPath: cmd.projectPath,
    });
  };

  const handleCustomSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onRunCoverage) {
      return;
    }
    const trimmed = customCommand.trim();
    if (trimmed.length === 0) {
      setCustomError("Please enter a command to run.");
      return;
    }
    setIsSubmittingCustom(true);
    setCustomError(null);
    try {
      await onRunCoverage({
        command: trimmed,
        ...(customProjectPath !== "." ? { projectPath: customProjectPath } : {}),
      });
      setIsMenuOpen(false);
      setIsCustomMode(false);
      setCustomCommand("");
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : "Failed to start custom coverage run.");
    } finally {
      setIsSubmittingCustom(false);
    }
  };

  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-[#1f2837] bg-[#0e131c]/95 px-4 backdrop-blur">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onLogoClick}
          className="flex shrink-0 items-center gap-2 rounded-md px-1.5 py-1 text-left transition hover:bg-slate-800/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          title="Return to Priority Queue"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md border border-sky-500/30 bg-sky-500/15 text-sky-300">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="hidden text-sm font-semibold tracking-tight text-slate-100 sm:inline">
            TestBrief
          </span>
        </button>

        <span aria-hidden="true" className="h-5 w-px bg-[#1f2837]" />

        {analysis ? (
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center gap-2">
                <span className="truncate font-mono text-sm font-semibold text-slate-100">
                  {analysis.workspaceName}
                </span>
                {analysis.gitBranch ? (
                  <span className="hidden items-center gap-1 rounded border border-slate-700/70 bg-slate-800/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 md:inline-flex">
                    <GitBranch className="h-3 w-3 text-slate-400" aria-hidden="true" />
                    {analysis.gitBranch}
                  </span>
                ) : null}
              </div>
              <span
                className="hidden truncate font-mono text-[11px] text-slate-400 xl:inline"
                title={analysis.workspacePath}
              >
                {analysis.workspacePath}
              </span>
            </div>

            <div className="hidden items-center gap-1.5 md:flex">
              {analysis.ecosystems.map((eco) => (
                <EcosystemBadge key={eco} ecosystem={eco} />
              ))}
            </div>

            <div className="hidden sm:flex">
              <ReportDiagnosticsPopover
                analysis={analysis}
                isStartingRun={isStartingRun}
                isRunActive={isRunActive}
                {...(onRunCoverage ? { onRunCoverage: handlePrimaryRun } : {})}
              />
            </div>
          </div>
        ) : (
          <span className="text-xs text-slate-400">No active repository</span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {analysis ? (
          <fieldset
            aria-label="Scope mode"
            className="inline-flex items-center rounded-md border border-[#2a364a] bg-[#0b0e14] p-0.5"
          >
            <button
              type="button"
              aria-pressed={!diffOnly}
              disabled={isTogglingDiff}
              onClick={() => {
                if (diffOnly) {
                  onToggleDiffOnly(false);
                }
              }}
              className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-60 ${
                !diffOnly
                  ? "bg-slate-800 text-slate-100 shadow-sm"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              All Files
            </button>
            <button
              type="button"
              aria-pressed={diffOnly}
              disabled={isTogglingDiff || !canFilterDiff}
              title={
                canFilterDiff
                  ? "Show only files modified in the current Git diff"
                  : "Git repository not detected"
              }
              onClick={() => {
                if (!diffOnly) {
                  onToggleDiffOnly(true);
                }
              }}
              className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-45 ${
                diffOnly
                  ? "bg-sky-500/20 text-sky-200 ring-1 ring-inset ring-sky-400/40"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <GitCompare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Git Diff Only</span>
              {analysis.summary.diffFileCount > 0 ? (
                <span className="rounded bg-sky-500/20 px-1 font-mono text-[10px] text-sky-200">
                  {analysis.summary.diffFileCount}
                </span>
              ) : null}
            </button>
          </fieldset>
        ) : null}

        {analysis && onExportChecklist ? (
          <button
            type="button"
            onClick={onExportChecklist}
            disabled={isExportingChecklist}
            title={
              diffOnly
                ? "Export Markdown review checklist for current Git diff"
                : "Export Markdown review checklist for workspace"
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2a364a] bg-[#141a25] px-2.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#1b2231] hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            {isExportingChecklist ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" aria-hidden="true" />
            ) : (
              <Download className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
            )}
            <span className="hidden lg:inline">Export Checklist</span>
          </button>
        ) : null}

        {analysis && onRunCoverage ? (
          <div ref={menuContainerRef} className="relative inline-flex">
            <button
              type="button"
              onClick={handlePrimaryRun}
              disabled={isStartingRun || isRunActive}
              title={
                selectedCommand
                  ? `Run ${selectedCommand.label}: ${selectedCommand.displayCommand}`
                  : "Run coverage test suite and stream live output"
              }
              className="inline-flex h-8 items-center gap-1.5 rounded-l-md border border-sky-500/45 bg-sky-500/15 px-2.5 text-xs font-medium text-sky-100 transition hover:border-sky-400/70 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              {isStartingRun || isRunActive ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-300" aria-hidden="true" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current text-sky-300" aria-hidden="true" />
              )}
              <span>{isRunActive ? "Running…" : "Run Coverage Now"}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setIsMenuOpen((prev) => !prev);
                setIsCustomMode(false);
                setCustomError(null);
              }}
              disabled={isStartingRun || isRunActive}
              aria-label="Select coverage runner or custom command"
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              title="Select coverage runner or custom command"
              className="inline-flex h-8 w-7 items-center justify-center rounded-r-md border border-l-0 border-sky-500/45 bg-sky-500/15 text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${isMenuOpen ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>

            {isMenuOpen ? (
              <div
                role="menu"
                aria-label="Coverage runner options"
                data-testid="runner-picker-menu"
                className="absolute right-0 top-full z-30 mt-1.5 w-80 rounded-lg border border-[#2a364a] bg-[#0e131c] p-1.5 shadow-2xl"
              >
                {!isCustomMode ? (
                  <>
                    <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Detected Coverage Runners
                    </div>
                    {runnerCommands.length > 0 ? (
                      <div className="flex flex-col gap-0.5">
                        {runnerCommands.map((cmd) => {
                          const key = getCommandKey(cmd);
                          const isSelected =
                            selectedCommand !== null && getCommandKey(selectedCommand) === key;
                          return (
                            <button
                              key={key}
                              type="button"
                              role="menuitem"
                              onClick={() => handleSelectDetectedCommand(cmd)}
                              className={`flex w-full flex-col gap-1 rounded-md px-2.5 py-2 text-left transition hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                                isSelected ? "bg-sky-500/10 ring-1 ring-inset ring-sky-500/30" : ""
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-xs font-medium text-slate-100">
                                  {cmd.label}
                                </span>
                                <EcosystemBadge ecosystem={cmd.ecosystem} />
                              </div>
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className="min-w-0 truncate font-mono text-[10.5px] text-slate-400"
                                  title={cmd.displayCommand}
                                >
                                  $ {cmd.displayCommand}
                                </span>
                                {cmd.projectPath !== "." ? (
                                  <span className="shrink-0 rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                    {cmd.projectPath}
                                  </span>
                                ) : null}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="px-2.5 py-2 text-xs text-slate-400">
                        No coverage runners auto-detected for this workspace.
                      </div>
                    )}

                    <div className="my-1.5 border-t border-[#1f2837]" />

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setIsCustomMode(true);
                        setCustomError(null);
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs font-medium text-sky-200 transition hover:bg-slate-800/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    >
                      <Terminal className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                      <span>Custom command…</span>
                    </button>
                  </>
                ) : (
                  <form
                    onSubmit={(e) => void handleCustomSubmit(e)}
                    className="flex flex-col gap-2.5 p-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-100">
                        Custom Coverage Command
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setIsCustomMode(false);
                          setCustomError(null);
                        }}
                        className="text-[11px] text-slate-400 hover:text-slate-200"
                      >
                        Back
                      </button>
                    </div>

                    <div className="flex flex-col gap-1">
                      <label htmlFor="custom-runner-command" className="sr-only">
                        Custom coverage command
                      </label>
                      <input
                        id="custom-runner-command"
                        type="text"
                        value={customCommand}
                        onChange={(e) => {
                          setCustomCommand(e.target.value);
                          if (customError) {
                            setCustomError(null);
                          }
                        }}
                        placeholder="e.g. npx vitest run --coverage"
                        className="h-8 w-full rounded-md border border-[#2a364a] bg-[#090d13] px-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
                      />
                      <span className="text-[10.5px] text-slate-400">
                        Executed without shell interpolation; metacharacters like{" "}
                        <code className="font-mono text-slate-300">; | &amp; $ `</code> are blocked.
                      </span>
                    </div>

                    {projectPathOptions.length > 1 ? (
                      <div className="flex flex-col gap-1">
                        <label
                          htmlFor="custom-runner-cwd"
                          className="text-[10.5px] font-medium text-slate-300"
                        >
                          Working directory
                        </label>
                        <select
                          id="custom-runner-cwd"
                          value={customProjectPath}
                          onChange={(e) => setCustomProjectPath(e.target.value)}
                          className="h-8 w-full rounded-md border border-[#2a364a] bg-[#090d13] px-2 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
                        >
                          {projectPathOptions.map((dir) => (
                            <option key={dir} value={dir}>
                              {dir === "." ? ". (workspace root)" : dir}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}

                    {customError ? (
                      <div
                        role="alert"
                        data-testid="custom-command-error"
                        className="flex items-start gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200"
                      >
                        <AlertTriangle
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400"
                          aria-hidden="true"
                        />
                        <span>{customError}</span>
                      </div>
                    ) : null}

                    <div className="flex items-center justify-end gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setIsMenuOpen(false);
                          setIsCustomMode(false);
                          setCustomError(null);
                        }}
                        className="inline-flex h-7 items-center rounded-md border border-[#2a364a] bg-[#141a25] px-2.5 text-xs font-medium text-slate-300 transition hover:bg-[#1b2231] hover:text-slate-100"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={
                          customCommand.trim().length === 0 ||
                          isSubmittingCustom ||
                          isStartingRun ||
                          isRunActive
                        }
                        className="inline-flex h-7 items-center gap-1.5 rounded-md border border-sky-500/45 bg-sky-500/20 px-2.5 text-xs font-medium text-sky-100 transition hover:bg-sky-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isSubmittingCustom ? (
                          <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        ) : (
                          <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                        )}
                        <span>Run Command</span>
                      </button>
                    </div>
                  </form>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {analysis ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            title="Re-scan workspace analysis"
            aria-label="Re-scan workspace analysis"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#2a364a] bg-[#141a25] text-slate-300 transition hover:border-slate-500 hover:bg-[#1b2231] hover:text-slate-100 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
        ) : null}

        <button
          type="button"
          onClick={onOpenPicker}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#2e3b50] bg-[#161c28] px-3 text-xs font-medium text-slate-100 transition hover:border-sky-400/60 hover:bg-[#1c2434] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <FolderOpen className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
          <span>{analysis ? "Switch Workspace" : "Open Workspace"}</span>
        </button>
      </div>
    </header>
  );
}
