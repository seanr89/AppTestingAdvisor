import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  buildTargetedAgentPrompt,
  formatMarkdownChecklist,
  formatWorkspaceJson,
  type LinkedTestSnippet,
} from "@ata/core";
import type { ExportFormat, ExportRequest, ExportResponse, WorkspaceAnalysis } from "@ata/shared";
import { filterWorkspaceAnalysisByDiff } from "./analyzer.js";
import { resolveSafeWorkspaceFilePath } from "./security.js";

export { buildTargetedAgentPrompt, formatMarkdownChecklist, formatWorkspaceJson };

const MAX_EXPORT_SOURCE_BYTES = 5 * 1024 * 1024;
const MAX_LINKED_TEST_FILES = 2;

export interface ExportResponseWithMime extends ExportResponse {
  mimeType: string;
}

export type ExportHandlerResult =
  { ok: true; payload: ExportResponseWithMime } | { ok: false; statusCode: number; error: string };

const VALID_EXPORT_FORMATS = new Set<ExportFormat>(["markdown", "json", "agent-prompt"]);

function sanitizeFilenameSegment(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : "target";
}

function readSafeTextFile(
  absolutePath: string,
): { ok: true; content: string } | { ok: false; statusCode: number; error: string } {
  let stats: import("node:fs").Stats;
  try {
    stats = statSync(absolutePath);
  } catch {
    return { ok: false, statusCode: 404, error: "Requested file not found on disk." };
  }
  if (!stats.isFile()) {
    return { ok: false, statusCode: 400, error: "Requested path is not a regular file." };
  }
  if (stats.size > MAX_EXPORT_SOURCE_BYTES) {
    return { ok: false, statusCode: 413, error: "Requested file exceeds maximum readable size." };
  }
  return { ok: true, content: readFileSync(absolutePath, "utf8") };
}

/**
 * Validates and parses a raw JSON body into an {@link ExportRequest}.
 */
export function parseExportRequestBody(
  raw: unknown,
  fallbackWorkspacePath?: string,
): { ok: true; value: ExportRequest } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Invalid export request body." };
  }

  const obj = raw as Record<string, unknown>;
  const rawFormat = obj.format;
  if (typeof rawFormat !== "string" || !VALID_EXPORT_FORMATS.has(rawFormat as ExportFormat)) {
    return {
      ok: false,
      error: 'Invalid or missing "format". Expected "markdown", "json", or "agent-prompt".',
    };
  }
  const format = rawFormat as ExportFormat;

  const rawWorkspacePath =
    typeof obj.workspacePath === "string" && obj.workspacePath.trim().length > 0
      ? obj.workspacePath.trim()
      : fallbackWorkspacePath;
  if (!rawWorkspacePath) {
    return { ok: false, error: "Invalid export request: non-empty 'workspacePath' is required." };
  }

  const request: ExportRequest = {
    workspacePath: rawWorkspacePath,
    format,
  };

  if (obj.filePath !== undefined) {
    if (typeof obj.filePath !== "string" || obj.filePath.trim().length === 0) {
      return { ok: false, error: "Invalid export request: 'filePath' must be a non-empty string." };
    }
    request.filePath = obj.filePath.trim();
  }

  if (obj.symbolId !== undefined) {
    if (typeof obj.symbolId !== "string" || obj.symbolId.trim().length === 0) {
      return { ok: false, error: "Invalid export request: 'symbolId' must be a non-empty string." };
    }
    request.symbolId = obj.symbolId.trim();
  }

  if (obj.diffOnly !== undefined) {
    if (typeof obj.diffOnly !== "boolean") {
      return { ok: false, error: "Invalid export request: 'diffOnly' must be a boolean." };
    }
    request.diffOnly = obj.diffOnly;
  }

  if (format === "agent-prompt" && !request.filePath) {
    return {
      ok: false,
      error: 'Invalid export request: "filePath" is required for format "agent-prompt".',
    };
  }

  return { ok: true, value: request };
}

/**
 * Generates a Markdown checklist, targeted coding-agent prompt, or formatted JSON export
 * strictly from the active workspace analysis with safe workspace-bound file reads.
 */
export function handleExportRequest(
  activeAnalysis: WorkspaceAnalysis | null,
  request: ExportRequest,
): ExportHandlerResult {
  if (activeAnalysis === null) {
    return { ok: false, statusCode: 404, error: "No active workspace selected." };
  }

  const resolvedRequested = path.resolve(request.workspacePath);
  const resolvedActive = path.resolve(activeAnalysis.workspacePath);
  if (resolvedRequested !== resolvedActive) {
    return {
      ok: false,
      statusCode: 400,
      error: `Requested workspacePath does not match the active workspace (${activeAnalysis.workspacePath}).`,
    };
  }

  if (request.format === "json") {
    const scoped = request.diffOnly
      ? filterWorkspaceAnalysisByDiff(activeAnalysis)
      : activeAnalysis;
    return {
      ok: true,
      payload: {
        format: "json",
        filename: request.diffOnly ? "ata-analysis-diff.json" : "ata-analysis.json",
        mimeType: "application/json; charset=utf-8",
        content: formatWorkspaceJson(scoped),
      },
    };
  }

  if (request.format === "markdown") {
    let scopedFilePath: string | undefined;
    if (request.filePath !== undefined) {
      const safePath = resolveSafeWorkspaceFilePath(activeAnalysis.workspacePath, request.filePath);
      if (!safePath.ok) {
        return {
          ok: false,
          statusCode: safePath.reason === "traversal" ? 403 : 400,
          error: safePath.message,
        };
      }
      const exists = activeAnalysis.files.some((f) => f.path === safePath.relativePosixPath);
      if (!exists) {
        return {
          ok: false,
          statusCode: 404,
          error: `File not found in active workspace analysis: ${safePath.relativePosixPath}`,
        };
      }
      scopedFilePath = safePath.relativePosixPath;
    }

    const baseName = scopedFilePath
      ? `${sanitizeFilenameSegment(path.posix.basename(scopedFilePath))}-checklist.md`
      : request.diffOnly
        ? "ata-review-checklist-diff.md"
        : "ata-review-checklist.md";

    return {
      ok: true,
      payload: {
        format: "markdown",
        filename: baseName,
        mimeType: "text/markdown; charset=utf-8",
        content: formatMarkdownChecklist(activeAnalysis, {
          ...(scopedFilePath ? { filePath: scopedFilePath } : {}),
          ...(request.diffOnly ? { diffOnly: true } : {}),
        }),
      },
    };
  }

  // format === "agent-prompt"
  if (!request.filePath) {
    return {
      ok: false,
      statusCode: 400,
      error: 'Invalid export request: "filePath" is required for format "agent-prompt".',
    };
  }

  const safeTarget = resolveSafeWorkspaceFilePath(activeAnalysis.workspacePath, request.filePath);
  if (!safeTarget.ok) {
    return {
      ok: false,
      statusCode: safeTarget.reason === "traversal" ? 403 : 400,
      error: safeTarget.message,
    };
  }

  const fileRecord = activeAnalysis.files.find((f) => f.path === safeTarget.relativePosixPath);
  if (!fileRecord) {
    return {
      ok: false,
      statusCode: 404,
      error: `File not found in active workspace analysis: ${safeTarget.relativePosixPath}`,
    };
  }

  if (request.symbolId) {
    const symbolExists = fileRecord.symbols.some(
      (s) => s.id === request.symbolId || s.name === request.symbolId,
    );
    if (!symbolExists) {
      return {
        ok: false,
        statusCode: 404,
        error: `Symbol "${request.symbolId}" not found in ${fileRecord.path}.`,
      };
    }
  }

  const targetRead = readSafeTextFile(safeTarget.absolutePath);
  if (!targetRead.ok) {
    return targetRead;
  }

  const linkedTestSnippets: LinkedTestSnippet[] = [];
  for (const linkedPath of fileRecord.linkedTestFiles) {
    if (linkedTestSnippets.length >= MAX_LINKED_TEST_FILES) {
      break;
    }
    const safeLinked = resolveSafeWorkspaceFilePath(activeAnalysis.workspacePath, linkedPath);
    if (!safeLinked.ok) {
      continue;
    }
    const linkedRead = readSafeTextFile(safeLinked.absolutePath);
    if (!linkedRead.ok) {
      continue;
    }
    linkedTestSnippets.push({
      path: safeLinked.relativePosixPath,
      content: linkedRead.content,
    });
  }

  const prompt = buildTargetedAgentPrompt(fileRecord, targetRead.content, {
    ...(request.symbolId ? { symbolId: request.symbolId } : {}),
    linkedTestSnippets,
  });

  const fileSlug = sanitizeFilenameSegment(path.posix.basename(fileRecord.path));
  const filename = request.symbolId
    ? `${fileSlug}-${sanitizeFilenameSegment(request.symbolId)}-prompt.md`
    : `${fileSlug}-agent-prompt.md`;

  return {
    ok: true,
    payload: {
      format: "agent-prompt",
      filename,
      mimeType: "text/markdown; charset=utf-8",
      content: prompt,
    },
  };
}
