import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  detectRunnerCommands,
  detectWorkspace,
  formatCommandDisplay,
  parseCommandOverride,
  RunAlreadyActiveError,
  type RunnerCommand,
  type RunnerManager,
  type RunSnapshot,
  toPosixPath,
  UnsafeCommandError,
} from "@ata/core";
import type {
  DetectedRunnerCommand,
  Ecosystem,
  RunCancelResponse,
  RunCommandsResponse,
  RunLogEvent,
  RunMode,
  RunStartRequest,
  RunStartResponse,
  WorkspaceAnalysis,
} from "@ata/shared";
import {
  extractSessionToken,
  resolveSafeWorkspaceFilePath,
  SESSION_TOKEN_QUERY_PARAM,
  tokensEqual,
} from "./security.js";

const MAX_TIMEOUT_MS = 60 * 60 * 1000;
const SSE_HEARTBEAT_MS = 15_000;

export interface ParsedRunStartRequest extends RunStartRequest {
  /** Optional timeout override in milliseconds. */
  timeoutMs?: number;
}

export interface RunRouteContext {
  runner: RunnerManager;
  token: string;
  getActiveAnalysis: () => WorkspaceAnalysis | null;
  refreshActiveWorkspace: (workspacePath: string) => Promise<void>;
  readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, statusCode: number, payload: unknown) => void;
  sendError: (res: ServerResponse, statusCode: number, error: string) => void;
  setSecurityHeaders: (res: ServerResponse) => void;
  registerSseClose: (closeFn: () => void) => () => void;
}

const VALID_ECOSYSTEMS = new Set<Ecosystem>(["node-ts", "dotnet"]);
const VALID_MODES = new Set<RunMode>(["coverage", "mutation"]);

function isTerminalEvent(event: RunLogEvent): boolean {
  if (event.type === "complete") {
    return true;
  }
  if (
    event.type === "error" &&
    (event.status === "failed" || event.status === "cancelled" || event.status === "completed")
  ) {
    return true;
  }
  return false;
}

function writeSseEvent(res: ServerResponse, event: RunLogEvent): boolean {
  if (res.writableEnded || res.destroyed) {
    return false;
  }
  res.write(`data: ${JSON.stringify(event)}\n\n`);
  return true;
}

function matchRunIdPath(
  pathname: string,
): { runId: string; action: "get" | "stream" | "cancel" } | null {
  if (!pathname.startsWith("/api/runs/")) {
    return null;
  }
  const rest = pathname.slice("/api/runs/".length);
  const parts = rest.split("/");
  const rawId = parts[0];
  if (!rawId) {
    return null;
  }
  let runId: string;
  try {
    runId = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (runId.length === 0 || runId.includes("/") || runId.includes("\0")) {
    return null;
  }

  if (parts.length === 1) {
    return { runId, action: "get" };
  }
  if (parts.length === 2 && parts[1] === "stream") {
    return { runId, action: "stream" };
  }
  if (parts.length === 2 && parts[1] === "cancel") {
    return { runId, action: "cancel" };
  }
  return null;
}

/**
 * Validates and parses a JSON body for `POST /api/runs`.
 */
export function parseRunStartBody(
  raw: unknown,
  fallbackWorkspacePath?: string,
): { ok: true; value: ParsedRunStartRequest } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Invalid run start request body." };
  }

  const obj = raw as Record<string, unknown>;
  const workspacePath =
    typeof obj.workspacePath === "string" && obj.workspacePath.trim().length > 0
      ? obj.workspacePath.trim()
      : fallbackWorkspacePath;
  if (!workspacePath) {
    return { ok: false, error: "Invalid run request: non-empty 'workspacePath' is required." };
  }

  const request: ParsedRunStartRequest = { workspacePath };

  if (obj.ecosystem !== undefined) {
    if (typeof obj.ecosystem !== "string" || !VALID_ECOSYSTEMS.has(obj.ecosystem as Ecosystem)) {
      return {
        ok: false,
        error: 'Invalid run request: "ecosystem" must be "node-ts" or "dotnet".',
      };
    }
    request.ecosystem = obj.ecosystem as Ecosystem;
  }

  if (obj.projectPath !== undefined) {
    if (typeof obj.projectPath !== "string" || obj.projectPath.trim().length === 0) {
      return {
        ok: false,
        error: "Invalid run request: 'projectPath' must be a non-empty string.",
      };
    }
    request.projectPath = obj.projectPath.trim();
  }

  if (obj.filePath !== undefined) {
    if (typeof obj.filePath !== "string" || obj.filePath.trim().length === 0) {
      return {
        ok: false,
        error: "Invalid run request: 'filePath' must be a non-empty string.",
      };
    }
    request.filePath = obj.filePath.trim();
  }

  if (obj.mode !== undefined) {
    if (typeof obj.mode !== "string" || !VALID_MODES.has(obj.mode as RunMode)) {
      return {
        ok: false,
        error: 'Invalid run request: "mode" must be "coverage" or "mutation".',
      };
    }
    request.mode = obj.mode as RunMode;
  }

  if (obj.command !== undefined) {
    if (typeof obj.command !== "string" || obj.command.trim().length === 0) {
      return {
        ok: false,
        error: "Invalid run request: 'command' must be a non-empty string.",
      };
    }
    request.command = obj.command;
  }

  if (obj.timeoutMs !== undefined) {
    if (
      typeof obj.timeoutMs !== "number" ||
      !Number.isFinite(obj.timeoutMs) ||
      obj.timeoutMs <= 0 ||
      obj.timeoutMs > MAX_TIMEOUT_MS
    ) {
      return {
        ok: false,
        error: `Invalid run request: 'timeoutMs' must be between 1 and ${MAX_TIMEOUT_MS}.`,
      };
    }
    request.timeoutMs = Math.floor(obj.timeoutMs);
  }

  return { ok: true, value: request };
}

function selectRunnerCommand(
  workspacePath: string,
  commands: readonly RunnerCommand[],
  request: ParsedRunStartRequest,
): RunnerCommand | null {
  let candidates = [...commands];

  if (request.ecosystem !== undefined) {
    candidates = candidates.filter((cmd) => cmd.ecosystem === request.ecosystem);
  }

  if (request.projectPath !== undefined) {
    const resolvedProject = path.resolve(workspacePath, request.projectPath);
    const exactMatches = candidates.filter((cmd) => path.resolve(cmd.cwd) === resolvedProject);
    if (exactMatches.length > 0) {
      candidates = exactMatches;
    } else {
      candidates = candidates.filter((cmd) => {
        const rel = path.relative(resolvedProject, path.resolve(cmd.cwd));
        return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
      });
    }
  }

  return candidates[0] ?? null;
}

/**
 * Handles `/api/runs`, `/api/runs/:id`, `/api/runs/:id/stream`, and `/api/runs/:id/cancel`.
 * Returns `true` if the request matched a run route and was handled, `false` otherwise.
 */
export async function handleRunRoute(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL,
  ctx: RunRouteContext,
): Promise<boolean> {
  const pathname = url.pathname;

  // POST /api/runs (already Host/Origin/token verified by app.ts because POST is mutating)
  if (method === "POST" && pathname === "/api/runs") {
    const activeAnalysis = ctx.getActiveAnalysis();
    if (activeAnalysis === null) {
      ctx.sendError(res, 404, "No active workspace selected.");
      return true;
    }

    let rawBody: unknown;
    try {
      rawBody = await ctx.readJsonBody(req);
    } catch (error) {
      ctx.sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
      return true;
    }

    const parsed = parseRunStartBody(rawBody, activeAnalysis.workspacePath);
    if (!parsed.ok) {
      ctx.sendError(res, 400, parsed.error);
      return true;
    }

    const request = parsed.value;
    const resolvedRequested = path.resolve(request.workspacePath);
    const resolvedActive = path.resolve(activeAnalysis.workspacePath);
    if (resolvedRequested !== resolvedActive) {
      ctx.sendError(
        res,
        400,
        `Requested workspacePath does not match the active workspace (${activeAnalysis.workspacePath}).`,
      );
      return true;
    }

    let validatedProjectDir = activeAnalysis.workspacePath;
    if (request.projectPath !== undefined && request.projectPath !== ".") {
      const safeProject = resolveSafeWorkspaceFilePath(
        activeAnalysis.workspacePath,
        request.projectPath,
      );
      if (!safeProject.ok) {
        ctx.sendError(res, safeProject.reason === "traversal" ? 403 : 400, safeProject.message);
        return true;
      }
      validatedProjectDir = safeProject.absolutePath;
    }

    if (request.filePath !== undefined) {
      const safeFile = resolveSafeWorkspaceFilePath(activeAnalysis.workspacePath, request.filePath);
      if (!safeFile.ok) {
        ctx.sendError(res, safeFile.reason === "traversal" ? 403 : 400, safeFile.message);
        return true;
      }
    }

    let command: string;
    let args: string[];
    let cwd: string;
    let ecosystem: Ecosystem | undefined = request.ecosystem;
    let label: string;

    if (request.command !== undefined) {
      try {
        const override = parseCommandOverride(request.command);
        command = override.command;
        args = override.args;
        cwd = validatedProjectDir;
        label = `Custom command (${command})`;
      } catch (error) {
        if (error instanceof UnsafeCommandError) {
          ctx.sendError(res, 400, error.message);
          return true;
        }
        throw error;
      }
    } else {
      const detection = detectWorkspace(activeAnalysis.workspacePath);
      const commands = detectRunnerCommands(activeAnalysis.workspacePath, detection.projects);
      const selected = selectRunnerCommand(activeAnalysis.workspacePath, commands, request);
      if (!selected) {
        ctx.sendError(
          res,
          400,
          "No supported coverage runner command detected for the active workspace/filter.",
        );
        return true;
      }
      command = selected.command;
      args = selected.args;
      cwd = selected.cwd;
      ecosystem = selected.ecosystem;
      label = selected.label;
    }

    try {
      const snapshot = ctx.runner.startRun({
        workspacePath: activeAnalysis.workspacePath,
        command,
        args,
        cwd,
        ...(ecosystem !== undefined ? { ecosystem } : {}),
        mode: request.mode ?? "coverage",
        label,
        ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
        onRunCompleted: async (completedSnapshot: RunSnapshot) => {
          await ctx.refreshActiveWorkspace(completedSnapshot.workspacePath);
        },
      });

      const response: RunStartResponse = {
        runId: snapshot.runId,
        command: snapshot.displayCommand,
        status: snapshot.status,
        startedAt: snapshot.startedAt,
      };
      ctx.sendJson(res, 202, response);
    } catch (error) {
      if (error instanceof RunAlreadyActiveError) {
        ctx.sendJson(res, 409, {
          error: error.message,
          activeRunId: error.activeRunId,
        });
        return true;
      }
      if (error instanceof UnsafeCommandError) {
        ctx.sendError(res, 400, error.message);
        return true;
      }
      throw error;
    }

    return true;
  }

  // GET /api/runs/commands
  if (method === "GET" && pathname === "/api/runs/commands") {
    const activeAnalysis = ctx.getActiveAnalysis();
    if (activeAnalysis === null) {
      ctx.sendError(res, 404, "No active workspace selected.");
      return true;
    }

    const detection = detectWorkspace(activeAnalysis.workspacePath);
    const detected = detectRunnerCommands(activeAnalysis.workspacePath, detection.projects);
    const commands: DetectedRunnerCommand[] = detected.map((cmd) => {
      const rel = path.relative(activeAnalysis.workspacePath, cmd.cwd);
      const projectPath = rel === "" ? "." : toPosixPath(rel);
      return {
        label: cmd.label,
        ecosystem: cmd.ecosystem,
        projectPath,
        displayCommand: formatCommandDisplay(cmd.command, cmd.args),
      };
    });

    const response: RunCommandsResponse = { commands };
    ctx.sendJson(res, 200, response);
    return true;
  }

  const matched = matchRunIdPath(pathname);
  if (!matched) {
    return false;
  }

  // GET /api/runs/:id
  if (method === "GET" && matched.action === "get") {
    const snapshot = ctx.runner.getRun(matched.runId);
    if (!snapshot) {
      ctx.sendError(res, 404, `Run not found: ${matched.runId}`);
      return true;
    }
    ctx.sendJson(res, 200, snapshot);
    return true;
  }

  // POST /api/runs/:id/cancel (already Host/Origin/token verified by app.ts)
  if (method === "POST" && matched.action === "cancel") {
    const existing = ctx.runner.getRun(matched.runId);
    if (!existing) {
      ctx.sendError(res, 404, `Run not found: ${matched.runId}`);
      return true;
    }
    const cancelled = await ctx.runner.cancelRun(matched.runId);
    const payload: RunCancelResponse = {
      ok: cancelled,
      runId: matched.runId,
    };
    ctx.sendJson(res, 200, payload);
    return true;
  }

  // GET /api/runs/:id/stream (SSE — requires X-ATA-Token header, ata_token cookie, or ?token=)
  if (method === "GET" && matched.action === "stream") {
    const candidateToken =
      extractSessionToken(req) ?? url.searchParams.get(SESSION_TOKEN_QUERY_PARAM) ?? undefined;
    if (!tokensEqual(ctx.token, candidateToken)) {
      ctx.sendError(res, 403, "Forbidden: missing or invalid session token.");
      return true;
    }

    let closed = false;
    let heartbeatTimer: NodeJS.Timeout | undefined;
    let unregisterSse: (() => void) | undefined;
    let unsubscribe: (() => void) | undefined;

    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      unsubscribe?.();
      unsubscribe = undefined;
      unregisterSse?.();
      unregisterSse = undefined;
    };

    const closeStream = (): void => {
      cleanup();
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    };

    const subscription = ctx.runner.subscribe(matched.runId, (event: RunLogEvent) => {
      if (closed) {
        return;
      }
      const wrote = writeSseEvent(res, event);
      if (!wrote || isTerminalEvent(event)) {
        closeStream();
      }
    });

    if (!subscription) {
      ctx.sendError(res, 404, `Run not found: ${matched.runId}`);
      return true;
    }

    unsubscribe = subscription.unsubscribe;

    ctx.setSecurityHeaders(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();

    for (const event of subscription.events) {
      if (!writeSseEvent(res, event)) {
        cleanup();
        return true;
      }
    }

    if (subscription.isTerminal) {
      closeStream();
      return true;
    }

    unregisterSse = ctx.registerSseClose(closeStream);

    heartbeatTimer = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      res.write(": ping\n\n");
    }, SSE_HEARTBEAT_MS);
    heartbeatTimer.unref();

    req.once("close", cleanup);
    res.once("close", cleanup);
    return true;
  }

  return false;
}
