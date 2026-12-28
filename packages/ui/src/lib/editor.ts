import type { Ecosystem } from "@ata/shared";

export type EditorScheme = "vscode" | "cursor" | "vscodium";

export const EDITOR_SCHEMES: ReadonlyArray<{ id: EditorScheme; label: string }> = [
  { id: "vscode", label: "VS Code" },
  { id: "cursor", label: "Cursor" },
  { id: "vscodium", label: "VSCodium" },
];

export const EDITOR_SCHEME_STORAGE_KEY = "ata.editorScheme";

export function isEditorScheme(value: unknown): value is EditorScheme {
  return value === "vscode" || value === "cursor" || value === "vscodium";
}

export function getEditorLabel(scheme: EditorScheme): string {
  return EDITOR_SCHEMES.find((entry) => entry.id === scheme)?.label ?? "VS Code";
}

export function getStoredEditorScheme(): EditorScheme {
  if (typeof window === "undefined") {
    return "vscode";
  }
  try {
    const raw = window.localStorage.getItem(EDITOR_SCHEME_STORAGE_KEY);
    return isEditorScheme(raw) ? raw : "vscode";
  } catch {
    return "vscode";
  }
}

export function setStoredEditorScheme(scheme: EditorScheme): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(EDITOR_SCHEME_STORAGE_KEY, scheme);
  } catch {
    // Ignore storage failures in private browsing or restricted contexts.
  }
}

export function formatPathLineRef(filePath: string, lineNumber?: number): string {
  if (typeof lineNumber === "number" && Number.isInteger(lineNumber) && lineNumber > 0) {
    return `${filePath}:${lineNumber}`;
  }
  return filePath;
}

export interface BuildEditorUriOptions {
  scheme: EditorScheme;
  workspacePath?: string | null;
  filePath: string;
  line?: number;
  column?: number;
}

/**
 * Builds an editor protocol URI (e.g. `vscode://file/<encodedAbsPath>:<line>`)
 * with proper per-segment URI encoding across macOS, Linux, and Windows paths.
 */
export function buildEditorUri({
  scheme,
  workspacePath,
  filePath,
  line,
  column,
}: BuildEditorUriOptions): string | null {
  const trimmedFile = filePath.trim();
  if (!trimmedFile) {
    return null;
  }

  const trimmedWorkspace = workspacePath?.trim() ?? "";
  const normFile = trimmedFile.replace(/\\/g, "/");
  const normWorkspace = trimmedWorkspace.replace(/\\/g, "/");

  const isFileAbsolute = normFile.startsWith("/") || /^[A-Za-z]:\//.test(normFile);
  if (!isFileAbsolute && !normWorkspace) {
    return null;
  }

  let combined: string;
  if (isFileAbsolute) {
    combined = normFile;
  } else {
    const base = normWorkspace === "/" ? "/" : normWorkspace.replace(/\/+$/, "");
    const rel = normFile.replace(/^\/+/, "");
    combined = base === "/" ? `/${rel}` : `${base}/${rel}`;
  }

  let encodedPath: string;
  if (combined.startsWith("//")) {
    const segments = combined
      .slice(2)
      .split("/")
      .filter((seg) => seg.length > 0 && seg !== ".")
      .map((seg) => encodeURIComponent(seg));
    if (segments.length === 0) {
      return null;
    }
    encodedPath = `//${segments.join("/")}`;
  } else {
    const segments = combined
      .split("/")
      .filter((seg) => seg.length > 0 && seg !== ".")
      .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)));
    if (segments.length === 0) {
      return null;
    }
    encodedPath = `/${segments.join("/")}`;
  }

  let suffix = "";
  if (typeof line === "number" && Number.isInteger(line) && line > 0) {
    suffix = `:${line}`;
    if (typeof column === "number" && Number.isInteger(column) && column > 0) {
      suffix += `:${column}`;
    }
  }

  return `${scheme}://file${encodedPath}${suffix}`;
}

function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:@+-]+$/.test(value)) {
    return value;
  }
  return `"${value.replace(/(["\\$`])/g, "\\$1")}"`;
}

/**
 * Builds a ready-to-run shell command for a linked test file.
 */
export function buildTestRunCommand(testPath: string, ecosystem: Ecosystem): string {
  const normalized = testPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");

  if (ecosystem === "dotnet" || /\.cs$/i.test(normalized)) {
    const lastSlash = normalized.lastIndexOf("/");
    const baseName = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
    if (/\.cs$/i.test(baseName)) {
      const className = baseName.slice(0, -3);
      if (className.length > 0) {
        const escapedClassName = className.replace(/(["\\$`])/g, "\\$1");
        return `dotnet test --filter "FullyQualifiedName~${escapedClassName}"`;
      }
    }
    return `dotnet test ${quoteShellArg(normalized)}`;
  }

  return `npx vitest run ${quoteShellArg(normalized)}`;
}
