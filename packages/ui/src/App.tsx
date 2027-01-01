import type {
  DetectedRunnerCommand,
  FileDetailResponse,
  RunLogEvent,
  RunStartRequest,
  TestingSetupGap,
  TransportClient,
  WorkspaceAnalysis,
} from "@ata/shared";
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnalysisWarningsBanner } from "./components/AnalysisWarningsBanner";
import { EmptyState } from "./components/EmptyState";
import { ExportPreviewModal } from "./components/ExportPreviewModal";
import { type KpiFilterTarget, KpiStrip } from "./components/KpiStrip";
import {
  DEFAULT_PRIORITY_QUEUE_FILTERS,
  PriorityQueue,
  type PriorityQueueFilterState,
} from "./components/PriorityQueue";
import {
  type RunnerDisplayStatus,
  RunnerDrawer,
  type RunnerLogLine,
} from "./components/RunnerDrawer";
import { SourceInspector } from "./components/SourceInspector";
import { TestingSetupBanner } from "./components/TestingSetupBanner";
import { type CoverageRunOptions, WorkspaceBar } from "./components/WorkspaceBar";
import { WorkspacePickerModal } from "./components/WorkspacePickerModal";
import { triggerTextDownload, tryCopyToClipboard } from "./lib/export-utils";
import { TransportError } from "./transport/http-client";

export interface AppProps {
  transport: TransportClient;
}

interface ToastState {
  id: number;
  tone: "success" | "error" | "info";
  message: string;
}

interface PreviewModalState {
  title: string;
  subtitle?: string;
  filename: string;
  content: string;
  mimeType: string;
}

interface RunnerState {
  isOpen: boolean;
  isMinimized: boolean;
  runId: string | null;
  command: string | null;
  status: RunnerDisplayStatus;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  logs: RunnerLogLine[];
  errorMessage: string | null;
}

const INITIAL_RUNNER_STATE: RunnerState = {
  isOpen: false,
  isMinimized: false,
  runId: null,
  command: null,
  status: "queued",
  startedAt: null,
  finishedAt: null,
  exitCode: null,
  logs: [],
  errorMessage: null,
};

function isTimeoutMessage(message: string | undefined): boolean {
  if (!message) {
    return false;
  }
  const lower = message.toLowerCase();
  return lower.includes("timed out") || lower.includes("timeout");
}

function getFallbackChecklistFilename(filePath?: string, diffOnly?: boolean): string {
  if (filePath) {
    const base = filePath.split("/").pop() ?? "file";
    return `${base}-checklist.md`;
  }
  return diffOnly ? "ata-review-checklist-diff.md" : "ata-review-checklist.md";
}

function getFallbackPromptFilename(filePath: string, symbolId?: string): string {
  const base = filePath.split("/").pop() ?? "file";
  return symbolId ? `${base}-${symbolId}-prompt.md` : `${base}-agent-prompt.md`;
}

export function App({ transport }: AppProps) {
  const [analysis, setAnalysis] = useState<WorkspaceAnalysis | null>(null);
  const [diffOnly, setDiffOnly] = useState(false);
  const [isTogglingDiff, setIsTogglingDiff] = useState(false);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [isPickerOpen, setIsPickerOpen] = useState(false);

  const [queueFilters, setQueueFilters] = useState<PriorityQueueFilterState>(
    DEFAULT_PRIORITY_QUEUE_FILTERS,
  );

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileDetail, setFileDetail] = useState<FileDetailResponse | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  // T15 Export / Prompt state
  const [isExportingChecklist, setIsExportingChecklist] = useState(false);
  const [isCopyingPrompt, setIsCopyingPrompt] = useState(false);
  const [copiedPromptSymbolId, setCopiedPromptSymbolId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [previewModal, setPreviewModal] = useState<PreviewModalState | null>(null);

  // T16 Live SSE Runner state
  const [runner, setRunner] = useState<RunnerState>(INITIAL_RUNNER_STATE);
  const [runnerCommands, setRunnerCommands] = useState<DetectedRunnerCommand[]>([]);
  const [lastRunRequest, setLastRunRequest] = useState<RunStartRequest | null>(null);
  const [isStartingRun, setIsStartingRun] = useState(false);
  const [isCancellingRun, setIsCancellingRun] = useState(false);

  // T17 Single-file mutation audit state
  const [isRunningMutationAudit, setIsRunningMutationAudit] = useState(false);
  const [configuringGapId, setConfiguringGapId] = useState<string | null>(null);
  const [mutationNotice, setMutationNotice] = useState<{
    filePath: string;
    message: string;
  } | null>(null);

  const unsubscribeRunRef = useRef<(() => void) | null>(null);
  const logSeqRef = useRef(0);
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const analysisRef = useRef<WorkspaceAnalysis | null>(null);
  const diffOnlyRef = useRef(false);
  const selectedFilePathRef = useRef<string | null>(null);

  analysisRef.current = analysis;
  diffOnlyRef.current = diffOnly;
  selectedFilePathRef.current = selectedFilePath;

  const showToast = useCallback((tone: ToastState["tone"], message: string) => {
    toastSeqRef.current += 1;
    setToast({ id: toastSeqRef.current, tone, message });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      unsubscribeRunRef.current?.();
      unsubscribeRunRef.current = null;
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const refreshAnalysisAfterRun = useCallback(
    async (workspacePath: string) => {
      try {
        const refreshed = await transport.getAnalysis(workspacePath, {
          diffOnly: diffOnlyRef.current,
        });
        setAnalysis(refreshed);
        const openPath = selectedFilePathRef.current;
        if (openPath && refreshed.files.some((f) => f.path === openPath)) {
          const updatedDetail = await transport.getFileDetail(refreshed.workspacePath, openPath);
          setFileDetail(updatedDetail);
        }
        showToast("success", "Coverage run completed — workspace analysis refreshed.");
      } catch (err) {
        showToast(
          "error",
          err instanceof Error
            ? `Run completed, but refresh failed: ${err.message}`
            : "Run completed, but failed to refresh workspace analysis.",
        );
      }
    },
    [showToast, transport],
  );

  const loadRunnerCommands = useCallback(
    async (workspacePath: string) => {
      try {
        const commands = await transport.listRunnerCommands(workspacePath);
        if (analysisRef.current?.workspacePath === workspacePath) {
          setRunnerCommands(commands);
        }
      } catch {
        if (analysisRef.current?.workspacePath === workspacePath) {
          setRunnerCommands([]);
        }
      }
    },
    [transport],
  );

  const loadActiveWorkspace = useCallback(async () => {
    setWorkspaceError(null);
    try {
      const data = await transport.getAnalysis("");
      analysisRef.current = data;
      setAnalysis(data);
      void loadRunnerCommands(data.workspacePath);
    } catch (err) {
      if (err instanceof TransportError && err.status === 404) {
        setAnalysis(null);
        setRunnerCommands([]);
      } else {
        setWorkspaceError(
          err instanceof Error ? err.message : "Failed to load active workspace analysis.",
        );
      }
    } finally {
      setIsLoadingWorkspace(false);
    }
  }, [loadRunnerCommands, transport]);

  useEffect(() => {
    void loadActiveWorkspace();
  }, [loadActiveWorkspace]);

  const handleSelectWorkspace = useCallback(
    async (workspacePath: string) => {
      const next = await transport.selectWorkspace({ path: workspacePath });
      unsubscribeRunRef.current?.();
      unsubscribeRunRef.current = null;
      setRunner(INITIAL_RUNNER_STATE);
      setLastRunRequest(null);
      analysisRef.current = next;
      setAnalysis(next);
      setDiffOnly(false);
      setQueueFilters(DEFAULT_PRIORITY_QUEUE_FILTERS);
      setSelectedFilePath(null);
      setFileDetail(null);
      setFileError(null);
      setMutationNotice(null);
      setWorkspaceError(null);
      void loadRunnerCommands(next.workspacePath);
    },
    [loadRunnerCommands, transport],
  );

  const handleToggleDiffOnly = useCallback(
    async (nextDiffOnly: boolean) => {
      if (!analysis) {
        return;
      }
      setIsTogglingDiff(true);
      setWorkspaceError(null);
      try {
        const nextAnalysis = await transport.getAnalysis(analysis.workspacePath, {
          diffOnly: nextDiffOnly,
        });
        setAnalysis(nextAnalysis);
        setDiffOnly(nextDiffOnly);
        if (selectedFilePath && !nextAnalysis.files.some((f) => f.path === selectedFilePath)) {
          setSelectedFilePath(null);
          setFileDetail(null);
          setFileError(null);
        }
      } catch (err) {
        setWorkspaceError(
          err instanceof Error ? err.message : "Failed to filter workspace by Git diff.",
        );
      } finally {
        setIsTogglingDiff(false);
      }
    },
    [analysis, selectedFilePath, transport],
  );

  const handleRefreshWorkspace = useCallback(async () => {
    if (!analysis) {
      return;
    }
    setIsRefreshing(true);
    setWorkspaceError(null);
    try {
      const scanned = await transport.selectWorkspace({ path: analysis.workspacePath });
      const refreshed = diffOnly
        ? await transport.getAnalysis(scanned.workspacePath, { diffOnly: true })
        : scanned;
      analysisRef.current = refreshed;
      setAnalysis(refreshed);
      void loadRunnerCommands(refreshed.workspacePath);
      if (selectedFilePath) {
        const stillExists = refreshed.files.some((f) => f.path === selectedFilePath);
        if (stillExists) {
          const updatedDetail = await transport.getFileDetail(
            refreshed.workspacePath,
            selectedFilePath,
          );
          setFileDetail(updatedDetail);
        } else {
          setSelectedFilePath(null);
          setFileDetail(null);
        }
      }
    } catch (err) {
      setWorkspaceError(err instanceof Error ? err.message : "Failed to re-scan workspace.");
    } finally {
      setIsRefreshing(false);
    }
  }, [analysis, diffOnly, loadRunnerCommands, selectedFilePath, transport]);

  const handleSelectFile = useCallback(
    async (filePath: string) => {
      if (!analysis) {
        return;
      }
      setSelectedFilePath(filePath);
      setIsLoadingFile(true);
      setFileError(null);
      setMutationNotice(null);
      try {
        const detail = await transport.getFileDetail(analysis.workspacePath, filePath);
        setFileDetail(detail);
      } catch (err) {
        setFileDetail(null);
        setFileError(err instanceof Error ? err.message : "Failed to load file detail.");
      } finally {
        setIsLoadingFile(false);
      }
    },
    [analysis, transport],
  );

  const handleBackToQueue = useCallback(() => {
    setSelectedFilePath(null);
    setFileDetail(null);
    setFileError(null);
    setMutationNotice(null);
  }, []);

  const handleKpiFilterSelect = useCallback((target: KpiFilterTarget) => {
    if (target === "all") {
      setQueueFilters(DEFAULT_PRIORITY_QUEUE_FILTERS);
      return;
    }
    setQueueFilters((prev) =>
      prev.gapFilter === target
        ? { ...prev, gapFilter: "all" }
        : { ...DEFAULT_PRIORITY_QUEUE_FILTERS, gapFilter: target },
    );
  }, []);

  const handleConfigureTestingSetup = useCallback(
    async (gap: TestingSetupGap) => {
      const active = analysisRef.current;
      if (!active) {
        return;
      }
      setConfiguringGapId(gap.id);
      try {
        const response = await transport.configureTestingSetup({
          workspacePath: active.workspacePath,
          category: gap.category,
          projectPath: gap.projectPath,
          projectName: gap.projectName,
          ...(gap.ecosystem ? { ecosystem: gap.ecosystem } : {}),
          diffOnly: diffOnlyRef.current,
        });
        analysisRef.current = response.analysis;
        setAnalysis(response.analysis);
        void loadRunnerCommands(response.analysis.workspacePath);
        const hintSuffix = response.nextSteps.length > 0 ? ` Next: ${response.nextSteps[0]}` : "";
        showToast("success", `${response.summary}${hintSuffix}`);
      } catch (err) {
        showToast(
          "error",
          err instanceof Error ? err.message : "Failed to configure testing setup.",
        );
      } finally {
        setConfiguringGapId(null);
      }
    },
    [loadRunnerCommands, showToast, transport],
  );

  const handleExportChecklist = useCallback(
    async (filePath?: string) => {
      if (!analysis) {
        return;
      }
      setIsExportingChecklist(true);
      try {
        const response = await transport.exportArtifact({
          workspacePath: analysis.workspacePath,
          format: "markdown",
          ...(filePath ? { filePath } : {}),
          diffOnly,
        });
        const filename = response.filename ?? getFallbackChecklistFilename(filePath, diffOnly);
        const copied = await tryCopyToClipboard(response.content);
        const downloaded = triggerTextDownload(
          filename,
          response.content,
          "text/markdown;charset=utf-8",
        );

        if (copied && downloaded) {
          showToast("success", `Checklist copied & downloaded (${filename}).`);
        } else if (downloaded) {
          showToast("success", `Checklist downloaded (${filename}).`);
        } else if (copied) {
          showToast("success", "Checklist copied to clipboard.");
        } else {
          setPreviewModal({
            title: "Markdown Review Checklist",
            subtitle:
              "Clipboard and automatic download are unavailable in this context. Copy the checklist below.",
            filename,
            content: response.content,
            mimeType: "text/markdown;charset=utf-8",
          });
          showToast("info", "Checklist ready in preview modal.");
        }
      } catch (err) {
        showToast(
          "error",
          err instanceof Error ? err.message : "Failed to export review checklist.",
        );
      } finally {
        setIsExportingChecklist(false);
      }
    },
    [analysis, diffOnly, showToast, transport],
  );

  const handleCopyAgentPrompt = useCallback(
    async (filePath: string, symbolId?: string) => {
      if (!analysis) {
        return;
      }
      setIsCopyingPrompt(true);
      try {
        const response = await transport.exportArtifact({
          workspacePath: analysis.workspacePath,
          format: "agent-prompt",
          filePath,
          ...(symbolId ? { symbolId } : {}),
        });
        const filename = response.filename ?? getFallbackPromptFilename(filePath, symbolId);
        const copied = await tryCopyToClipboard(response.content);

        if (copied) {
          const marker = symbolId ?? "__file__";
          setCopiedPromptSymbolId(marker);
          if (copiedTimerRef.current !== null) {
            window.clearTimeout(copiedTimerRef.current);
          }
          copiedTimerRef.current = window.setTimeout(() => {
            setCopiedPromptSymbolId((prev) => (prev === marker ? null : prev));
          }, 2000);
          showToast(
            "success",
            symbolId
              ? "Targeted symbol agent prompt copied to clipboard."
              : "Targeted agent prompt copied to clipboard.",
          );
        } else {
          setPreviewModal({
            title: symbolId ? "Targeted Symbol Agent Prompt" : "Targeted Coding Agent Prompt",
            filename,
            content: response.content,
            mimeType: "text/markdown;charset=utf-8",
          });
          showToast("info", "Clipboard unavailable — opened agent prompt preview.");
        }
      } catch (err) {
        showToast("error", err instanceof Error ? err.message : "Failed to generate agent prompt.");
      } finally {
        setIsCopyingPrompt(false);
      }
    },
    [analysis, showToast, transport],
  );

  const handleRunMutationAudit = useCallback(
    async (filePath: string) => {
      const active = analysisRef.current;
      if (!active) {
        return;
      }
      const fileRecord =
        fileDetail?.file.path === filePath
          ? fileDetail.file
          : active.files.find((f) => f.path === filePath);
      if (!fileRecord) {
        return;
      }

      setIsRunningMutationAudit(true);
      setMutationNotice(null);
      try {
        const result = await transport.startMutationAudit({
          workspacePath: active.workspacePath,
          filePath,
          ecosystem: fileRecord.ecosystem,
        });

        if (result.status === "unavailable") {
          setMutationNotice({ filePath, message: result.setupHint });
          return;
        }

        const refreshed = await transport.getAnalysis(active.workspacePath, {
          diffOnly: diffOnlyRef.current,
        });
        setAnalysis(refreshed);
        if (selectedFilePathRef.current === filePath) {
          const updatedDetail = await transport.getFileDetail(refreshed.workspacePath, filePath);
          setFileDetail(updatedDetail);
        }

        const count = result.survivingMutants.length;
        showToast(
          count > 0 ? "info" : "success",
          count > 0
            ? `Mutation audit completed — ${count} surviving ${count === 1 ? "mutant" : "mutants"} found.`
            : "Mutation audit completed — no surviving mutants detected.",
        );
      } catch (err) {
        showToast("error", err instanceof Error ? err.message : "Failed to run mutation audit.");
      } finally {
        setIsRunningMutationAudit(false);
      }
    },
    [fileDetail, showToast, transport],
  );

  const handleRunEvent = useCallback(
    (event: RunLogEvent, workspacePath: string) => {
      const nextLine = (stream: RunnerLogLine["stream"], text: string): RunnerLogLine => {
        logSeqRef.current += 1;
        return {
          id: logSeqRef.current,
          stream,
          text,
          timestamp: event.timestamp,
        };
      };

      if (event.type === "stdout") {
        const text = event.line ?? event.message ?? "";
        setRunner((prev) => ({
          ...prev,
          logs: [...prev.logs, nextLine("stdout", text)],
        }));
        return;
      }

      if (event.type === "stderr") {
        const text = event.line ?? event.message ?? "";
        setRunner((prev) => ({
          ...prev,
          logs: [...prev.logs, nextLine("stderr", text)],
        }));
        return;
      }

      if (event.type === "status") {
        const nextStatus: RunnerDisplayStatus = isTimeoutMessage(event.message)
          ? "timeout"
          : (event.status ?? "running");
        setRunner((prev) => ({
          ...prev,
          status: nextStatus,
          logs: event.message ? [...prev.logs, nextLine("system", event.message)] : prev.logs,
        }));
        return;
      }

      if (event.type === "complete") {
        const finalStatus: RunnerDisplayStatus = isTimeoutMessage(event.message)
          ? "timeout"
          : (event.status ?? "completed");
        unsubscribeRunRef.current?.();
        unsubscribeRunRef.current = null;
        setIsCancellingRun(false);
        setRunner((prev) => ({
          ...prev,
          status: finalStatus,
          finishedAt: event.timestamp,
          exitCode: event.exitCode ?? prev.exitCode,
          logs: event.message ? [...prev.logs, nextLine("system", event.message)] : prev.logs,
          errorMessage:
            finalStatus === "failed" || finalStatus === "timeout"
              ? (event.message ?? prev.errorMessage)
              : prev.errorMessage,
        }));

        if (finalStatus === "completed") {
          void refreshAnalysisAfterRun(workspacePath);
        } else if (finalStatus === "cancelled") {
          showToast("info", "Coverage run cancelled.");
        } else if (finalStatus === "timeout") {
          showToast("error", event.message ?? "Coverage run timed out.");
        } else {
          showToast("error", event.message ?? "Coverage run failed.");
        }
        return;
      }

      if (event.type === "error") {
        const errorText = event.message ?? event.line ?? "Coverage runner encountered an error.";
        const timedOut = isTimeoutMessage(errorText);
        const isTerminal =
          timedOut ||
          event.status === "failed" ||
          event.status === "cancelled" ||
          event.status === "completed";
        const nextStatus: RunnerDisplayStatus = timedOut ? "timeout" : (event.status ?? "failed");

        if (isTerminal) {
          unsubscribeRunRef.current?.();
          unsubscribeRunRef.current = null;
          setIsCancellingRun(false);
        }

        setRunner((prev) => ({
          ...prev,
          status: isTerminal ? nextStatus : prev.status,
          finishedAt: isTerminal ? event.timestamp : prev.finishedAt,
          exitCode: event.exitCode ?? prev.exitCode,
          errorMessage: errorText,
          logs: [...prev.logs, nextLine("stderr", errorText)],
        }));

        if (isTerminal) {
          showToast("error", errorText);
        }
      }
    },
    [refreshAnalysisAfterRun, showToast],
  );

  const handleRunCoverage = useCallback(
    async (options?: CoverageRunOptions) => {
      const active = analysisRef.current;
      if (!active) {
        return;
      }

      const request: RunStartRequest = {
        workspacePath: active.workspacePath,
        mode: "coverage",
        ...(options?.ecosystem ? { ecosystem: options.ecosystem } : {}),
        ...(options?.projectPath ? { projectPath: options.projectPath } : {}),
        ...(options?.command ? { command: options.command } : {}),
      };

      setIsStartingRun(true);
      setIsCancellingRun(false);

      try {
        const started = await transport.startCoverageRun(request);

        unsubscribeRunRef.current?.();
        unsubscribeRunRef.current = null;
        logSeqRef.current = 0;
        setLastRunRequest(request);

        setRunner({
          isOpen: true,
          isMinimized: false,
          runId: started.runId,
          command: started.command,
          status: started.status,
          startedAt: started.startedAt,
          finishedAt: null,
          exitCode: null,
          logs: [],
          errorMessage: null,
        });

        const unsubscribe = transport.subscribeRunLogs(
          started.runId,
          (event) => handleRunEvent(event, active.workspacePath),
          (err) => {
            setRunner((prev) => ({
              ...prev,
              errorMessage: err.message,
            }));
          },
        );
        unsubscribeRunRef.current = unsubscribe;
      } catch (err) {
        if (options?.command && err instanceof TransportError && err.status === 400) {
          throw err;
        }
        const message = err instanceof Error ? err.message : "Failed to start coverage run.";
        setLastRunRequest(request);
        setRunner({
          isOpen: true,
          isMinimized: false,
          runId: null,
          command: options?.command ?? null,
          status: "failed",
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          exitCode: null,
          logs: [],
          errorMessage: message,
        });
        showToast("error", message);
      } finally {
        setIsStartingRun(false);
      }
    },
    [handleRunEvent, showToast, transport],
  );

  const handleRerun = useCallback(() => {
    if (!lastRunRequest) {
      void handleRunCoverage();
      return;
    }
    void handleRunCoverage({
      ...(lastRunRequest.ecosystem ? { ecosystem: lastRunRequest.ecosystem } : {}),
      ...(lastRunRequest.projectPath ? { projectPath: lastRunRequest.projectPath } : {}),
      ...(lastRunRequest.command ? { command: lastRunRequest.command } : {}),
    });
  }, [handleRunCoverage, lastRunRequest]);

  const handleCancelRun = useCallback(async () => {
    if (!runner.runId) {
      return;
    }
    setIsCancellingRun(true);
    try {
      await transport.cancelRun(runner.runId);
      setRunner((prev) => {
        if (prev.status !== "running" && prev.status !== "queued") {
          return prev;
        }
        logSeqRef.current += 1;
        return {
          ...prev,
          logs: [
            ...prev.logs,
            {
              id: logSeqRef.current,
              stream: "system",
              text: "Cancellation requested…",
              timestamp: new Date().toISOString(),
            },
          ],
        };
      });
    } catch (err) {
      setIsCancellingRun(false);
      showToast("error", err instanceof Error ? err.message : "Failed to cancel coverage run.");
    }
  }, [runner.runId, showToast, transport]);

  const handleCloseRunner = useCallback(() => {
    unsubscribeRunRef.current?.();
    unsubscribeRunRef.current = null;
    setRunner((prev) => ({
      ...prev,
      isOpen: false,
    }));
  }, []);

  const isRunActive = runner.status === "queued" || runner.status === "running";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0b0e14] text-slate-100">
      <WorkspaceBar
        analysis={analysis}
        diffOnly={diffOnly}
        isTogglingDiff={isTogglingDiff}
        isRefreshing={isRefreshing}
        isExportingChecklist={isExportingChecklist}
        isStartingRun={isStartingRun}
        isRunActive={isRunActive && runner.runId !== null}
        runnerCommands={runnerCommands}
        onToggleDiffOnly={(next) => void handleToggleDiffOnly(next)}
        onExportChecklist={() => void handleExportChecklist()}
        onRunCoverage={(options) => handleRunCoverage(options)}
        onOpenPicker={() => setIsPickerOpen(true)}
        onRefresh={() => void handleRefreshWorkspace()}
        onLogoClick={handleBackToQueue}
      />

      <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4">
        {isLoadingWorkspace ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-sky-400" aria-hidden="true" />
            <span>Loading workspace analysis…</span>
          </div>
        ) : !analysis ? (
          <EmptyState onOpenWorkspace={() => setIsPickerOpen(true)} errorMessage={workspaceError} />
        ) : selectedFilePath !== null ? (
          <SourceInspector
            key={selectedFilePath}
            detail={fileDetail}
            isLoading={isLoadingFile}
            error={fileError}
            workspacePath={analysis.workspacePath}
            onNotify={showToast}
            onBack={handleBackToQueue}
            onExportChecklist={() => void handleExportChecklist(selectedFilePath)}
            isExportingChecklist={isExportingChecklist}
            onCopyAgentPrompt={(symbolId) => void handleCopyAgentPrompt(selectedFilePath, symbolId)}
            isCopyingPrompt={isCopyingPrompt}
            copiedPromptSymbolId={copiedPromptSymbolId}
            onRunMutationAudit={() => void handleRunMutationAudit(selectedFilePath)}
            isRunningMutationAudit={isRunningMutationAudit}
            mutationNotice={
              mutationNotice?.filePath === selectedFilePath ? mutationNotice.message : null
            }
            onDismissMutationNotice={() => setMutationNotice(null)}
          />
        ) : (
          <>
            {workspaceError ? (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200"
              >
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
                <span>{workspaceError}</span>
              </div>
            ) : null}

            <KpiStrip
              analysis={analysis}
              activeFilter={
                queueFilters.gapFilter === "uncovered-branches" ||
                queueFilters.gapFilter === "high-risk"
                  ? queueFilters.gapFilter
                  : null
              }
              onFilterSelect={handleKpiFilterSelect}
            />

            <TestingSetupBanner
              gaps={analysis.testingSetupGaps}
              onConfigureGap={(gap) => void handleConfigureTestingSetup(gap)}
              configuringGapId={configuringGapId}
            />

            <AnalysisWarningsBanner key={analysis.workspacePath} warnings={analysis.warnings} />

            <PriorityQueue
              files={analysis.files}
              ecosystems={analysis.ecosystems}
              selectedFilePath={selectedFilePath}
              diffOnly={diffOnly}
              filters={queueFilters}
              onFiltersChange={setQueueFilters}
              onSelectFile={(filePath) => void handleSelectFile(filePath)}
            />
          </>
        )}
      </main>

      <RunnerDrawer
        isOpen={runner.isOpen}
        isMinimized={runner.isMinimized}
        runId={runner.runId}
        command={runner.command}
        status={runner.status}
        startedAt={runner.startedAt}
        finishedAt={runner.finishedAt}
        exitCode={runner.exitCode}
        logs={runner.logs}
        errorMessage={runner.errorMessage}
        isCancelling={isCancellingRun}
        isStartingRun={isStartingRun}
        onCancel={() => void handleCancelRun()}
        onRerun={handleRerun}
        onNotify={showToast}
        onToggleMinimize={() =>
          setRunner((prev) => ({
            ...prev,
            isMinimized: !prev.isMinimized,
          }))
        }
        onClose={handleCloseRunner}
      />

      {toast ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="app-toast"
          className={`fixed right-4 z-40 flex max-w-sm items-center gap-2 rounded-lg border px-3 py-2 text-xs shadow-xl backdrop-blur ${
            runner.isOpen ? (runner.isMinimized ? "bottom-14" : "bottom-64") : "bottom-4"
          } ${
            toast.tone === "success"
              ? "border-emerald-500/45 bg-[#0c1a16]/95 text-emerald-100"
              : toast.tone === "error"
                ? "border-rose-500/45 bg-[#1e0f14]/95 text-rose-100"
                : "border-sky-500/45 bg-[#0d1624]/95 text-sky-100"
          }`}
        >
          {toast.tone === "success" ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          ) : toast.tone === "error" ? (
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" aria-hidden="true" />
          ) : (
            <Info className="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <ExportPreviewModal
        isOpen={previewModal !== null}
        title={previewModal?.title ?? ""}
        subtitle={previewModal?.subtitle}
        filename={previewModal?.filename ?? "export.md"}
        content={previewModal?.content ?? ""}
        mimeType={previewModal?.mimeType}
        onClose={() => setPreviewModal(null)}
      />

      <WorkspacePickerModal
        isOpen={isPickerOpen}
        activeWorkspacePath={analysis?.workspacePath ?? null}
        transport={transport}
        onClose={() => setIsPickerOpen(false)}
        onSelectWorkspace={handleSelectWorkspace}
      />
    </div>
  );
}
