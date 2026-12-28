import type { DirectoryListing, RecentWorkspace, TransportClient } from "@ata/shared";
import {
  ArrowUp,
  ChevronRight,
  Clock,
  Folder,
  FolderGit2,
  FolderOpen,
  Loader2,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { EcosystemBadge } from "./Badges";

export interface WorkspacePickerModalProps {
  isOpen: boolean;
  activeWorkspacePath: string | null;
  transport: TransportClient;
  onClose: () => void;
  onSelectWorkspace: (workspacePath: string) => Promise<void>;
}

export function WorkspacePickerModal({
  isOpen,
  activeWorkspacePath,
  transport,
  onClose,
  onSelectWorkspace,
}: WorkspacePickerModalProps) {
  const [recent, setRecent] = useState<RecentWorkspace[]>([]);
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [isLoadingDirs, setIsLoadingDirs] = useState(false);
  const [isPicking, setIsPicking] = useState(false);
  const [pickerNotice, setPickerNotice] = useState<string | null>(null);
  const [removingPath, setRemovingPath] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDirectory = useCallback(
    async (targetPath?: string) => {
      setIsLoadingDirs(true);
      setError(null);
      try {
        const result = await transport.listDirectories(
          targetPath ? { path: targetPath } : undefined,
        );
        setListing(result);
        setPathInput(result.currentPath);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to list directories.");
      } finally {
        setIsLoadingDirs(false);
      }
    },
    [transport],
  );

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    let cancelled = false;
    setError(null);
    setPickerNotice(null);

    transport
      .listRecentWorkspaces()
      .then((items) => {
        if (!cancelled) {
          setRecent(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRecent([]);
        }
      });

    void loadDirectory(activeWorkspacePath ?? undefined);

    return () => {
      cancelled = true;
    };
  }, [isOpen, activeWorkspacePath, transport, loadDirectory]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isSubmitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleOpenPath = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) {
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await onSelectWorkspace(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open workspace.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemoveRecent = async (targetPath: string) => {
    setRemovingPath(targetPath);
    setError(null);
    try {
      const updated = await transport.removeRecentWorkspace(targetPath);
      setRecent(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove recent workspace.");
    } finally {
      setRemovingPath((prev) => (prev === targetPath ? null : prev));
    }
  };

  const handlePickNativeFolder = async () => {
    setIsPicking(true);
    setError(null);
    setPickerNotice(null);
    try {
      const initialPath =
        listing?.currentPath || pathInput.trim() || activeWorkspacePath || undefined;
      const result = await transport.pickDirectory(initialPath ? { initialPath } : undefined);
      if (result.cancelled) {
        if (result.unavailable) {
          setPickerNotice(
            result.reason ??
              "Native folder picker is unavailable here. Use the built-in browser or enter a path.",
          );
        }
        return;
      }
      if (result.path) {
        setPathInput(result.path);
        await handleOpenPath(result.path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to open system folder picker.");
    } finally {
      setIsPicking(false);
    }
  };

  const handlePathFormSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = pathInput.trim();
    if (trimmed) {
      void loadDirectory(trimmed);
    }
  };

  const selectedPath = listing?.currentPath ?? pathInput;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-picker-title"
    >
      <div className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[#2a364a] bg-[#0f141d] shadow-2xl shadow-black/70">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#1f2837] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <FolderOpen className="h-4 w-4 text-sky-400" aria-hidden="true" />
            <h2 id="workspace-picker-title" className="text-sm font-semibold text-slate-100">
              Open / Switch Workspace
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close workspace picker"
            className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[260px_minmax(0,1fr)]">
          {/* Recent Workspaces sidebar */}
          <aside className="flex min-h-0 min-w-0 flex-col border-b border-[#1f2837] bg-[#0b0f16] md:border-r md:border-b-0">
            <div className="flex items-center gap-1.5 border-b border-[#1f2837] px-4 py-2.5 text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Recent Workspaces
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {recent.length === 0 ? (
                <p className="px-2 py-4 text-xs text-slate-500">No recent workspaces yet.</p>
              ) : (
                <ul className="space-y-1">
                  {recent.map((item) => {
                    const isActive = item.path === activeWorkspacePath;
                    const isRemoving = removingPath === item.path;
                    return (
                      <li key={item.path}>
                        <div
                          className={`group flex items-start gap-1 rounded-lg border transition ${
                            isActive
                              ? "border-sky-500/40 bg-sky-500/10"
                              : "border-transparent hover:border-[#253042] hover:bg-[#141a25]"
                          }`}
                        >
                          <button
                            type="button"
                            disabled={isSubmitting || isRemoving}
                            onClick={() => void handleOpenPath(item.path)}
                            className="min-w-0 flex-1 px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate font-mono text-xs font-medium text-slate-100">
                                {item.name}
                              </span>
                              {isActive ? (
                                <span className="rounded bg-sky-500/20 px-1 py-0.5 text-[9px] font-semibold text-sky-300 uppercase">
                                  Active
                                </span>
                              ) : null}
                            </div>
                            <p
                              className="mt-0.5 truncate font-mono text-[10px] text-slate-500"
                              title={item.path}
                            >
                              {item.path}
                            </p>
                            {item.ecosystems.length > 0 ? (
                              <div className="mt-1.5 flex flex-wrap gap-1">
                                {item.ecosystems.map((eco) => (
                                  <EcosystemBadge key={eco} ecosystem={eco} />
                                ))}
                              </div>
                            ) : null}
                          </button>
                          <button
                            type="button"
                            disabled={isSubmitting || isRemoving}
                            onClick={() => void handleRemoveRecent(item.path)}
                            aria-label={`Remove ${item.name} from recent workspaces`}
                            title={`Remove ${item.name} from recent workspaces`}
                            className="mr-1 mt-1.5 inline-flex min-h-[24px] min-w-[24px] shrink-0 items-center justify-center rounded text-slate-500 opacity-70 transition hover:bg-rose-500/15 hover:text-rose-300 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40"
                          >
                            {isRemoving ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>

          {/* Directory Browser */}
          <div className="flex min-h-0 min-w-0 flex-col">
            <form
              onSubmit={handlePathFormSubmit}
              className="flex items-center gap-2 border-b border-[#1f2837] bg-[#111620] px-4 py-2.5"
            >
              <button
                type="button"
                onClick={() => listing?.parentPath && void loadDirectory(listing.parentPath)}
                disabled={!listing?.parentPath || isLoadingDirs}
                title="Go to parent directory"
                aria-label="Go to parent directory"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[#2a364a] bg-[#0b0e14] text-slate-300 transition hover:bg-slate-800 disabled:opacity-40"
              >
                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <input
                type="text"
                value={pathInput}
                onChange={(event) => setPathInput(event.target.value)}
                placeholder="/path/to/repository"
                aria-label="Directory path"
                className="h-8 min-w-0 flex-1 rounded-md border border-[#2a364a] bg-[#0b0e14] px-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={isLoadingDirs || isPicking || isSubmitting}
                className="h-8 shrink-0 rounded-md border border-[#2a364a] bg-[#161c28] px-3 text-xs font-medium text-slate-200 transition hover:bg-[#1e2636] disabled:opacity-50"
              >
                Go
              </button>
              <button
                type="button"
                onClick={() => void handlePickNativeFolder()}
                disabled={isPicking || isSubmitting}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-sky-500/35 bg-sky-500/10 px-3 text-xs font-medium text-sky-200 transition hover:bg-sky-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50"
              >
                {isPicking ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {isPicking ? "Opening…" : "Choose Folder…"}
              </button>
            </form>

            {pickerNotice ? (
              <div
                role="status"
                className="mx-4 mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
              >
                {pickerNotice}
              </div>
            ) : null}

            {error ? (
              <div
                role="alert"
                className="mx-4 mt-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                {error}
              </div>
            ) : null}

            <div className="min-h-[260px] flex-1 overflow-y-auto p-2">
              {isLoadingDirs ? (
                <div className="flex h-48 items-center justify-center gap-2 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" aria-hidden="true" />
                  Loading directories…
                </div>
              ) : listing && listing.entries.length > 0 ? (
                <ul className="space-y-0.5">
                  {listing.entries.map((entry) => (
                    <li key={entry.path}>
                      <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 transition hover:bg-[#161c28]">
                        <button
                          type="button"
                          onClick={() => void loadDirectory(entry.path)}
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                        >
                          {entry.isGitRepo ? (
                            <FolderGit2
                              className="h-4 w-4 shrink-0 text-sky-400"
                              aria-hidden="true"
                            />
                          ) : (
                            <Folder
                              className="h-4 w-4 shrink-0 text-slate-400"
                              aria-hidden="true"
                            />
                          )}
                          <span className="truncate font-mono text-xs text-slate-200">
                            {entry.name}
                          </span>
                          {entry.detectedEcosystems && entry.detectedEcosystems.length > 0 ? (
                            <span className="hidden items-center gap-1 sm:inline-flex">
                              {entry.detectedEcosystems.map((eco) => (
                                <EcosystemBadge key={eco} ecosystem={eco} />
                              ))}
                            </span>
                          ) : null}
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          {entry.isGitRepo || (entry.detectedEcosystems?.length ?? 0) > 0 ? (
                            <button
                              type="button"
                              disabled={isSubmitting}
                              onClick={() => void handleOpenPath(entry.path)}
                              className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300 transition hover:bg-sky-500/20"
                            >
                              Open
                            </button>
                          ) : null}
                          <ChevronRight className="h-3.5 w-3.5 text-slate-600" aria-hidden="true" />
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="flex h-48 items-center justify-center text-xs text-slate-500">
                  No subdirectories found in this folder.
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="flex flex-col gap-2.5 border-t border-[#1f2837] bg-[#111620] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <span
                className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-400"
                title={selectedPath || undefined}
              >
                Selected: {selectedPath}
              </span>
              <div className="flex shrink-0 items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isSubmitting}
                  className="h-8 shrink-0 whitespace-nowrap rounded-md border border-[#2a364a] px-3 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSubmitting || !(listing?.currentPath || pathInput.trim())}
                  onClick={() => void handleOpenPath(selectedPath)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-sky-400/50 bg-sky-500/20 px-3.5 text-xs font-medium text-sky-100 transition hover:bg-sky-500/30 disabled:opacity-50"
                >
                  {isSubmitting ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  {isSubmitting ? "Analyzing…" : "Open This Folder"}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
