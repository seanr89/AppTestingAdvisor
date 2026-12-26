import { FolderOpen, ShieldAlert } from "lucide-react";

export function EmptyState({
  onOpenWorkspace,
  errorMessage,
}: {
  onOpenWorkspace: () => void;
  errorMessage?: string | null;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
      <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-xl border border-slate-700/70 bg-[#111620] shadow-lg shadow-black/40">
        <ShieldAlert className="h-7 w-7 text-sky-400" aria-hidden="true" />
      </div>
      <h1 className="text-lg font-semibold tracking-tight text-slate-100">No workspace loaded</h1>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-400">
        Select a local Node/TypeScript, .NET, or polyglot monorepo directory to inspect coverage
        reports, partial branches, and testing gaps.
      </p>
      {errorMessage ? (
        <div
          role="alert"
          className="mt-4 max-w-md rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-200"
        >
          {errorMessage}
        </div>
      ) : null}
      <button
        type="button"
        onClick={onOpenWorkspace}
        className="mt-6 inline-flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-500/15 px-4 py-2 text-sm font-medium text-sky-200 transition hover:border-sky-400/70 hover:bg-sky-500/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
      >
        <FolderOpen className="h-4 w-4" aria-hidden="true" />
        Open Workspace
      </button>
    </div>
  );
}
