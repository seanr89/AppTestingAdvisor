import type { FileDetailResponse, TransportClient, WorkspaceAnalysis } from "@ata/shared";
import { AlertTriangle, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "./components/EmptyState";
import { KpiStrip } from "./components/KpiStrip";
import { PriorityQueue } from "./components/PriorityQueue";
import { SourceInspector } from "./components/SourceInspector";
import { WorkspaceBar } from "./components/WorkspaceBar";
import { WorkspacePickerModal } from "./components/WorkspacePickerModal";
import { TransportError } from "./transport/http-client";

export interface AppProps {
  transport: TransportClient;
}

export function App({ transport }: AppProps) {
  const [analysis, setAnalysis] = useState<WorkspaceAnalysis | null>(null);
  const [diffOnly, setDiffOnly] = useState(false);
  const [isTogglingDiff, setIsTogglingDiff] = useState(false);
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);

  const [isPickerOpen, setIsPickerOpen] = useState(false);

  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileDetail, setFileDetail] = useState<FileDetailResponse | null>(null);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  const loadActiveWorkspace = useCallback(async () => {
    setWorkspaceError(null);
    try {
      const data = await transport.getAnalysis("");
      setAnalysis(data);
    } catch (err) {
      if (err instanceof TransportError && err.status === 404) {
        setAnalysis(null);
      } else {
        setWorkspaceError(
          err instanceof Error ? err.message : "Failed to load active workspace analysis.",
        );
      }
    } finally {
      setIsLoadingWorkspace(false);
    }
  }, [transport]);

  useEffect(() => {
    void loadActiveWorkspace();
  }, [loadActiveWorkspace]);

  const handleSelectWorkspace = useCallback(
    async (workspacePath: string) => {
      const next = await transport.selectWorkspace({ path: workspacePath });
      setAnalysis(next);
      setDiffOnly(false);
      setSelectedFilePath(null);
      setFileDetail(null);
      setFileError(null);
      setWorkspaceError(null);
    },
    [transport],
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
      setAnalysis(refreshed);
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
  }, [analysis, diffOnly, selectedFilePath, transport]);

  const handleSelectFile = useCallback(
    async (filePath: string) => {
      if (!analysis) {
        return;
      }
      setSelectedFilePath(filePath);
      setIsLoadingFile(true);
      setFileError(null);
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
  }, []);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#0b0e14] text-slate-100">
      <WorkspaceBar
        analysis={analysis}
        diffOnly={diffOnly}
        isTogglingDiff={isTogglingDiff}
        isRefreshing={isRefreshing}
        onToggleDiffOnly={(next) => void handleToggleDiffOnly(next)}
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
            onBack={handleBackToQueue}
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

            <KpiStrip analysis={analysis} />

            {analysis.warnings.length > 0 ? (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2 text-[11px] text-amber-200/90">
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
                  aria-hidden="true"
                />
                <span className="truncate">{analysis.warnings[0]}</span>
                {analysis.warnings.length > 1 ? (
                  <span className="shrink-0 font-mono text-amber-300/80">
                    +{analysis.warnings.length - 1} more
                  </span>
                ) : null}
              </div>
            ) : null}

            <PriorityQueue
              files={analysis.files}
              ecosystems={analysis.ecosystems}
              selectedFilePath={selectedFilePath}
              diffOnly={diffOnly}
              onSelectFile={(filePath) => void handleSelectFile(filePath)}
            />
          </>
        )}
      </main>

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
