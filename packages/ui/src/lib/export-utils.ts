/**
 * Attempts to write text to the system clipboard.
 * Returns `true` on success, `false` when the Clipboard API is unavailable or denied.
 */
export async function tryCopyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Triggers a client-side file download for exported Markdown/JSON text.
 * Returns `false` if Blob URL APIs are unavailable (e.g. non-browser test environments).
 */
export function triggerTextDownload(
  filename: string,
  content: string,
  mimeType = "text/markdown;charset=utf-8",
): boolean {
  if (
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return false;
  }

  let objectUrl: string | null = null;
  try {
    const blob = new Blob([content], { type: mimeType });
    objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return true;
  } catch {
    return false;
  } finally {
    if (objectUrl && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/**
 * Formats byte size concisely for export preview badges.
 */
export function formatByteSize(text: string): string {
  const bytes =
    typeof TextEncoder !== "undefined" ? new TextEncoder().encode(text).length : text.length;
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}
