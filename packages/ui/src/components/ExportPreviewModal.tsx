import { Check, ClipboardCopy, Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatByteSize, triggerTextDownload, tryCopyToClipboard } from "../lib/export-utils";

export interface ExportPreviewModalProps {
  isOpen: boolean;
  title: string;
  subtitle?: string;
  filename: string;
  content: string;
  mimeType?: string;
  onClose: () => void;
}

export function ExportPreviewModal({
  isOpen,
  title,
  subtitle,
  filename,
  content,
  mimeType = "text/markdown;charset=utf-8",
  onClose,
}: ExportPreviewModalProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setCopied(false);
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.select();
    }, 0);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.clearTimeout(timer);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleSelectAll = () => {
    textareaRef.current?.focus();
    textareaRef.current?.select();
  };

  const handleRetryCopy = async () => {
    const ok = await tryCopyToClipboard(content);
    if (ok) {
      setCopied(true);
    } else {
      handleSelectAll();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="export-preview-modal"
    >
      <div className="flex max-h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[#2a364a] bg-[#0e131c] shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-[#1f2837] px-4 py-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {subtitle ??
                "Clipboard access is unavailable in this browser context. Copy the text below or download it."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export preview"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 border-b border-[#1f2837] bg-[#111620] px-4 py-2">
          <div className="flex items-center gap-2 font-mono text-[11px] text-slate-300">
            <span className="truncate">{filename}</span>
            <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-400">
              {formatByteSize(content)}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSelectAll}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2a364a] bg-[#161c28] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#1d2636]"
            >
              Select All
            </button>
            <button
              type="button"
              onClick={() => void handleRetryCopy()}
              className="inline-flex h-7 items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 text-[11px] font-medium text-sky-100 transition hover:bg-sky-500/25"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                  Copied!
                </>
              ) : (
                <>
                  <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                  Copy
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => triggerTextDownload(filename, content, mimeType)}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#2a364a] bg-[#161c28] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-slate-500 hover:bg-[#1d2636]"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Download
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden p-4">
          <textarea
            ref={textareaRef}
            readOnly
            value={content}
            aria-label="Exported content preview"
            className="h-[46vh] w-full resize-none rounded-lg border border-[#1f2837] bg-[#080b10] p-3 font-mono text-xs leading-relaxed text-slate-200 focus:border-sky-400/60 focus:outline-none"
          />
        </div>
      </div>
    </div>
  );
}
