import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { configureTestingSetup, RunnerManager, UnsafeSetupPathError } from "@ata/core";
import type {
  ConfigureTestingSetupResponse,
  DirectoryEntry,
  DirectoryListing,
  Ecosystem,
  FileAnalysisRecord,
  FileDetailResponse,
  HealthResponse,
  SourceLanguage,
  TestingSetupGapCategory,
  WorkspaceAnalysis,
  WorkspaceSelectRequest,
} from "@ata/shared";
import {
  EcosystemSchema,
  TestingSetupGapCategorySchema,
  WorkspaceAnalysisSchema,
} from "@ata/shared";
import {
  type AnalyzeWorkspaceOptions,
  analyzeWorkspace,
  computeWorkspaceSummary,
  filterWorkspaceAnalysisByDiff,
  InvalidWorkspaceError,
  WorkspaceNotFoundError,
} from "./analyzer.js";
import {
  type DirectoryPickerOptions,
  parsePickDirectoryBody,
  pickNativeDirectory,
} from "./directory-picker.js";
import { handleExportRequest, parseExportRequestBody } from "./export-handler.js";
import { handleMutationAuditRoute, type MutationAuditOptions } from "./mutation-routes.js";
import { handleRunRoute } from "./run-routes.js";
import {
  buildSessionCookieHeader,
  extractSessionToken,
  generateSessionToken,
  hasRawPathTraversal,
  resolveSafeStaticFilePath,
  resolveSafeWorkspaceFilePath,
  SESSION_TOKEN_QUERY_PARAM,
  tokensEqual,
  verifyRequestSecurity,
} from "./security.js";
import { WorkspaceStore } from "./workspace-store.js";

export const SERVER_VERSION = "0.1.0";
export const LOOPBACK_HOST = "127.0.0.1";
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const MAX_SOURCE_FILE_BYTES = 5 * 1024 * 1024;

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

export interface StartServerOptions {
  /** Must strictly be `"127.0.0.1"`. Defaults to `"127.0.0.1"`. */
  host?: string;
  /** Port to listen on (`0` picks an ephemeral port). Defaults to `4173`. */
  port?: number;
  /** Optional workspace directory to analyze immediately on startup. */
  workspacePath?: string;
  /** Optional coverage report paths/globs for the initial workspace analysis. */
  reportPaths?: readonly string[];
  /** Optional path to `@ata/ui` `dist/` directory for static SPA serving. */
  staticDir?: string;
  /** Override path to `workspaces.json` registry file. */
  storePath?: string;
  /** Optional fixed session token (auto-generated when omitted). */
  token?: string;
  /** Optional additional loopback-only dev origins (e.g. `http://127.0.0.1:5173` for Vite HMR). */
  allowedOrigins?: readonly string[];
  /**
   * When true, require the session token on non-health GET API endpoints as well as
   * all mutating endpoints. Defaults to `false` (mutations always require the token).
   */
  requireTokenForApiReads?: boolean;
  /** Optional injected RunnerManager instance for test/custom lifecycle configuration. */
  runnerManager?: RunnerManager;
  /** Optional injected Stryker mutation audit runners/probes for deterministic testing. */
  mutationAudit?: MutationAuditOptions;
  /** Optional injected native OS folder picker options for deterministic testing. */
  directoryPicker?: DirectoryPickerOptions;
}

export interface ServerInstance {
  server: http.Server;
  host: typeof LOOPBACK_HOST;
  port: number;
  url: string;
  bootstrapUrl: string;
  token: string;
  store: WorkspaceStore;
  runner: RunnerManager;
  getActiveAnalysis(): WorkspaceAnalysis | null;
  close(): Promise<void>;
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  setSecurityHeaders(res);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res: ServerResponse, statusCode: number, error: string): void {
  sendJson(res, statusCode, { error });
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        req.destroy();
        reject(new Error("Request body exceeds maximum size."));
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (raw.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON request body."));
      }
    });

    req.on("error", reject);
  });
}

function detectSourceLanguage(filePath: string): SourceLanguage {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
      return "typescript";
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return "javascript";
    case ".cs":
      return "csharp";
    case ".dart":
      return "dart";
    case ".json":
      return "json";
    case ".xml":
    case ".csproj":
    case ".props":
    case ".targets":
      return "xml";
    default:
      return "text";
  }
}

function shallowDetectEcosystems(dirPath: string): Ecosystem[] {
  const ecosystems: Ecosystem[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dirPath);
  } catch {
    return ecosystems;
  }

  const hasNode = entries.some((name) => name === "package.json" || name === "tsconfig.json");
  const hasDotNet = entries.some((name) => name.endsWith(".sln") || name.endsWith(".csproj"));
  const hasDart = entries.includes("pubspec.yaml");
  if (hasDotNet) {
    ecosystems.push("dotnet");
  }
  if (hasDart) {
    ecosystems.push("flutter-dart");
  }
  if (hasNode) {
    ecosystems.push("node-ts");
  }
  return ecosystems;
}

function listDirectoriesSafe(requestedDir?: string): DirectoryListing {
  const targetDir =
    requestedDir && requestedDir.trim().length > 0 ? path.resolve(requestedDir) : os.homedir();

  let stats: import("node:fs").Stats;
  try {
    stats = statSync(targetDir);
  } catch {
    throw new WorkspaceNotFoundError(targetDir);
  }
  if (!stats.isDirectory()) {
    throw new InvalidWorkspaceError(`Path is not a directory: ${targetDir}`);
  }

  const rawEntries = readdirSync(targetDir, { withFileTypes: true });
  const entries: DirectoryEntry[] = [];

  for (const entry of rawEntries) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (entry.name.startsWith(".") || entry.name === "node_modules") {
      continue;
    }

    const fullPath = path.join(targetDir, entry.name);
    const detectedEcosystems = shallowDetectEcosystems(fullPath);
    const isGitRepo = existsSync(path.join(fullPath, ".git"));

    entries.push({
      name: entry.name,
      path: fullPath,
      isDirectory: true,
      ...(isGitRepo ? { isGitRepo: true } : {}),
      ...(detectedEcosystems.length > 0 ? { detectedEcosystems } : {}),
    });
  }

  entries.sort((a, b) => a.name.localeCompare(b.name));

  const parentDir = path.dirname(targetDir);
  return {
    currentPath: targetDir,
    parentPath: parentDir === targetDir ? null : parentDir,
    entries,
  };
}

function isTruthyQuery(value: string | null): boolean {
  return value === "true" || value === "1";
}

function filterAndSortFiles(
  files: readonly FileAnalysisRecord[],
  searchParams: URLSearchParams,
): FileAnalysisRecord[] {
  const diffOnly = isTruthyQuery(searchParams.get("diffOnly"));
  const staleOnly = isTruthyQuery(searchParams.get("staleOnly"));
  const ecosystem = searchParams.get("ecosystem");
  const search = searchParams.get("search")?.trim().toLowerCase() ?? "";
  const sortKey = searchParams.get("sort") ?? "risk";
  const orderParam = searchParams.get("order");

  let result = files.filter((file) => {
    if (diffOnly && !file.inCurrentDiff) {
      return false;
    }
    if (staleOnly && !file.isCoverageStale) {
      return false;
    }
    const parsedEco = ecosystem ? EcosystemSchema.safeParse(ecosystem) : null;
    if (parsedEco?.success && file.ecosystem !== parsedEco.data) {
      return false;
    }
    if (search.length > 0 && !file.path.toLowerCase().includes(search)) {
      return false;
    }
    return true;
  });

  const defaultOrder =
    sortKey === "path" || sortKey === "lineCoverage" || sortKey === "branchCoverage"
      ? "asc"
      : "desc";
  const dir =
    (orderParam === "asc" || orderParam === "desc" ? orderParam : defaultOrder) === "asc" ? 1 : -1;

  result = [...result].sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case "path":
        cmp = a.path.localeCompare(b.path);
        break;
      case "lineCoverage":
        cmp = a.lineCoveragePct - b.lineCoveragePct;
        break;
      case "branchCoverage":
        cmp = a.branchCoveragePct - b.branchCoveragePct;
        break;
      case "commits90d":
        cmp = a.commits90d - b.commits90d;
        break;
      default:
        cmp = a.riskScore - b.riskScore;
        break;
    }
    if (cmp !== 0) {
      return cmp * dir;
    }
    return a.path.localeCompare(b.path);
  });

  return result;
}

function injectTokenMeta(html: string, token: string): string {
  const metaTag = `<meta name="ata-token" content="${token}">`;
  if (html.includes("</head>")) {
    return html.replace("</head>", `  ${metaTag}\n  </head>`);
  }
  return `${metaTag}\n${html}`;
}

function serveIndexHtml(
  res: ServerResponse,
  indexPath: string,
  token: string,
  options: { includeToken: boolean; setCookie: boolean },
): void {
  setSecurityHeaders(res);
  let html = readFileSync(indexPath, "utf8");
  if (options.includeToken) {
    html = injectTokenMeta(html, token);
  }
  const headers: Record<string, string | number> = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(html),
  };
  if (options.setCookie) {
    headers["Set-Cookie"] = buildSessionCookieHeader(token);
  }
  res.writeHead(200, headers);
  res.end(html);
}

function handleFileDetail(
  res: ServerResponse,
  activeAnalysis: WorkspaceAnalysis | null,
  rawRequestedPath: string,
): void {
  if (activeAnalysis === null) {
    sendError(res, 404, "No active workspace selected.");
    return;
  }

  const safePath = resolveSafeWorkspaceFilePath(activeAnalysis.workspacePath, rawRequestedPath);
  if (!safePath.ok) {
    sendError(res, safePath.reason === "traversal" ? 403 : 400, safePath.message);
    return;
  }

  const fileRecord = activeAnalysis.files.find((f) => f.path === safePath.relativePosixPath);
  if (fileRecord === undefined) {
    sendError(
      res,
      404,
      `File not found in active workspace analysis: ${safePath.relativePosixPath}`,
    );
    return;
  }

  let stats: import("node:fs").Stats;
  try {
    stats = statSync(safePath.absolutePath);
  } catch {
    sendError(res, 404, `File not found on disk: ${safePath.relativePosixPath}`);
    return;
  }
  if (!stats.isFile()) {
    sendError(res, 400, "Requested path is not a regular file.");
    return;
  }
  if (stats.size > MAX_SOURCE_FILE_BYTES) {
    sendError(res, 413, "Requested file exceeds maximum readable size.");
    return;
  }

  const content = readFileSync(safePath.absolutePath, "utf8");
  const payload: FileDetailResponse = {
    file: fileRecord,
    content,
    language: detectSourceLanguage(fileRecord.path),
  };
  sendJson(res, 200, payload);
}

function parseWorkspaceSelectBody(raw: unknown): WorkspaceSelectRequest | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.path !== "string" || obj.path.trim().length === 0) {
    return null;
  }

  const req: WorkspaceSelectRequest = {
    path: obj.path.trim(),
  };

  if (typeof obj.diffOnly === "boolean") {
    req.diffOnly = obj.diffOnly;
  }
  if (typeof obj.baseBranch === "string" && obj.baseBranch.trim().length > 0) {
    req.baseBranch = obj.baseBranch.trim();
  }
  if (Array.isArray(obj.reportPaths)) {
    const valid = obj.reportPaths.filter(
      (item): item is string => typeof item === "string" && item.trim().length > 0,
    );
    req.reportPaths = valid;
  }
  if (Array.isArray(obj.pathMappings)) {
    const valid = obj.pathMappings.filter(
      (item): item is { from: string; to: string } =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as { from?: unknown }).from === "string" &&
        typeof (item as { to?: unknown }).to === "string",
    );
    req.pathMappings = valid;
  }

  return req;
}

/**
 * Starts the localhost TestBrief HTTP server bound strictly to `127.0.0.1`.
 */
export async function startServer(options: StartServerOptions = {}): Promise<ServerInstance> {
  const host = options.host ?? LOOPBACK_HOST;
  if (host !== LOOPBACK_HOST) {
    throw new Error(
      `Refusing to bind non-loopback host "${host}". Server must bind to ${LOOPBACK_HOST}.`,
    );
  }

  const requestedPort = options.port ?? 4173;
  const token = options.token ?? generateSessionToken();
  const requireTokenForApiReads = options.requireTokenForApiReads ?? false;
  const store = new WorkspaceStore({ storePath: options.storePath });
  const runner = options.runnerManager ?? new RunnerManager();
  const staticDir = options.staticDir ? path.resolve(options.staticDir) : undefined;
  const openSseClosers = new Set<() => void>();

  let activeAnalysis: WorkspaceAnalysis | null = null;
  let activeAnalyzeOptions: AnalyzeWorkspaceOptions = {};
  if (options.workspacePath) {
    activeAnalyzeOptions = { reportPaths: options.reportPaths };
    activeAnalysis = await analyzeWorkspace(options.workspacePath, activeAnalyzeOptions);
    store.record({
      path: activeAnalysis.workspacePath,
      name: activeAnalysis.workspaceName,
      ecosystems: activeAnalysis.ecosystems,
    });
  }

  const refreshActiveWorkspace = async (workspacePath: string): Promise<void> => {
    const resolvedTarget = path.resolve(workspacePath);
    if (!activeAnalysis || path.resolve(activeAnalysis.workspacePath) !== resolvedTarget) {
      return;
    }
    const refreshed = await analyzeWorkspace(resolvedTarget, activeAnalyzeOptions);
    // Guard against workspace switch while re-analysis was running.
    if (activeAnalysis && path.resolve(activeAnalysis.workspacePath) === resolvedTarget) {
      activeAnalysis = refreshed;
    }
  };

  const applyFileAnalysisUpdate = (
    workspacePath: string,
    updatedFile: FileAnalysisRecord,
  ): WorkspaceAnalysis | null => {
    const resolvedTarget = path.resolve(workspacePath);
    if (!activeAnalysis || path.resolve(activeAnalysis.workspacePath) !== resolvedTarget) {
      return null;
    }
    const exists = activeAnalysis.files.some((file) => file.path === updatedFile.path);
    if (!exists) {
      return null;
    }
    const nextFiles = activeAnalysis.files
      .map((file) => (file.path === updatedFile.path ? updatedFile : file))
      .sort((a, b) => b.riskScore - a.riskScore || a.path.localeCompare(b.path));
    const nextAnalysis = WorkspaceAnalysisSchema.parse({
      ...activeAnalysis,
      files: nextFiles,
      summary: computeWorkspaceSummary(
        nextFiles,
        activeAnalysis.summary.excludedFiles,
        activeAnalysis.ecosystems,
      ),
    });
    activeAnalysis = nextAnalysis;
    return nextAnalysis;
  };

  let boundPort = requestedPort;

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url ?? "/";
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(rawUrl, `http://${LOOPBACK_HOST}:${boundPort}`);
      const pathname = url.pathname;
      const isApiRoute = pathname === "/api" || pathname.startsWith("/api/");
      const isHealthRoute = method === "GET" && pathname === "/api/health";
      const isMutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

      const security = verifyRequestSecurity(req, boundPort, token, {
        requireToken: isMutating || (isApiRoute && !isHealthRoute && requireTokenForApiReads),
        additionalAllowedOrigins: options.allowedOrigins,
      });
      if (!security.allowed) {
        sendError(res, security.statusCode ?? 403, security.error ?? "Forbidden.");
        return;
      }

      // --- API routes ---
      if (isHealthRoute) {
        const health: HealthResponse & { status: "ok"; activeWorkspacePath?: string } = {
          ok: true,
          status: "ok",
          version: SERVER_VERSION,
          ...(activeAnalysis
            ? {
                workspacePath: activeAnalysis.workspacePath,
                activeWorkspacePath: activeAnalysis.workspacePath,
              }
            : {}),
        };
        sendJson(res, 200, health);
        return;
      }

      if (method === "GET" && pathname === "/api/workspace") {
        if (activeAnalysis === null) {
          sendError(res, 404, "No active workspace selected.");
          return;
        }
        const diffOnly = isTruthyQuery(url.searchParams.get("diffOnly"));
        const payload = diffOnly ? filterWorkspaceAnalysisByDiff(activeAnalysis) : activeAnalysis;
        sendJson(res, 200, payload);
        return;
      }

      if (method === "POST" && pathname === "/api/workspace/select") {
        let rawBody: unknown;
        try {
          rawBody = await readJsonBody(req);
        } catch (error) {
          sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
          return;
        }

        const parsedBody = parseWorkspaceSelectBody(rawBody);
        if (parsedBody === null) {
          sendError(res, 400, "Invalid workspace select request: non-empty 'path' is required.");
          return;
        }

        try {
          const nextAnalyzeOptions: AnalyzeWorkspaceOptions = {
            reportPaths: parsedBody.reportPaths,
            baseBranch: parsedBody.baseBranch,
            pathMappings: parsedBody.pathMappings,
          };
          const fullAnalysis = await analyzeWorkspace(parsedBody.path, nextAnalyzeOptions);
          activeAnalysis = fullAnalysis;
          activeAnalyzeOptions = nextAnalyzeOptions;
          store.record({
            path: fullAnalysis.workspacePath,
            name: fullAnalysis.workspaceName,
            ecosystems: fullAnalysis.ecosystems,
          });

          const responsePayload = parsedBody.diffOnly
            ? filterWorkspaceAnalysisByDiff(fullAnalysis)
            : fullAnalysis;
          sendJson(res, 200, responsePayload);
        } catch (error) {
          if (error instanceof WorkspaceNotFoundError) {
            sendError(res, 404, error.message);
          } else if (error instanceof InvalidWorkspaceError) {
            sendError(res, 400, error.message);
          } else {
            throw error;
          }
        }
        return;
      }

      if (method === "POST" && pathname === "/api/testing-setup/configure") {
        if (activeAnalysis === null) {
          sendError(res, 404, "No active workspace selected.");
          return;
        }

        let rawBody: unknown;
        try {
          rawBody = await readJsonBody(req);
        } catch (error) {
          sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
          return;
        }

        if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
          sendError(res, 400, "Invalid request body: expected JSON object.");
          return;
        }

        const body = rawBody as Record<string, unknown>;
        const categoryParsed = TestingSetupGapCategorySchema.safeParse(body.category);
        if (!categoryParsed.success) {
          sendError(res, 400, "Invalid or missing testing setup gap 'category'.");
          return;
        }

        const projectPath = typeof body.projectPath === "string" ? body.projectPath.trim() : "";
        if (projectPath.length === 0) {
          sendError(res, 400, "Invalid or missing 'projectPath'.");
          return;
        }

        const projectName =
          typeof body.projectName === "string" && body.projectName.trim().length > 0
            ? body.projectName.trim()
            : undefined;
        const ecosystemParsed =
          body.ecosystem !== undefined ? EcosystemSchema.safeParse(body.ecosystem) : null;
        if (ecosystemParsed && !ecosystemParsed.success) {
          sendError(res, 400, "Invalid 'ecosystem' value.");
          return;
        }
        const diffOnly = body.diffOnly === true;

        try {
          const result = configureTestingSetup({
            workspacePath: activeAnalysis.workspacePath,
            category: categoryParsed.data as TestingSetupGapCategory,
            projectPath,
            ...(projectName ? { projectName } : {}),
            ...(ecosystemParsed?.success ? { ecosystem: ecosystemParsed.data } : {}),
            detectedEcosystems: activeAnalysis.ecosystems,
          });

          const fullAnalysis = await analyzeWorkspace(
            activeAnalysis.workspacePath,
            activeAnalyzeOptions,
          );
          activeAnalysis = fullAnalysis;

          const responsePayload: ConfigureTestingSetupResponse = {
            ...result,
            analysis: diffOnly ? filterWorkspaceAnalysisByDiff(fullAnalysis) : fullAnalysis,
          };
          sendJson(res, 200, responsePayload);
        } catch (error) {
          if (error instanceof UnsafeSetupPathError) {
            sendError(res, 403, error.message);
          } else {
            sendError(
              res,
              400,
              error instanceof Error ? error.message : "Failed to configure testing setup.",
            );
          }
        }
        return;
      }

      if (method === "POST" && pathname === "/api/export") {
        let rawBody: unknown;
        try {
          rawBody = await readJsonBody(req);
        } catch (error) {
          sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
          return;
        }

        const parsed = parseExportRequestBody(rawBody, activeAnalysis?.workspacePath);
        if (!parsed.ok) {
          sendError(res, 400, parsed.error);
          return;
        }

        const result = handleExportRequest(activeAnalysis, parsed.value);
        if (!result.ok) {
          sendError(res, result.statusCode, result.error);
          return;
        }

        sendJson(res, 200, result.payload);
        return;
      }

      if (pathname === "/api/mutation-audit") {
        const handled = await handleMutationAuditRoute(req, res, method, url, {
          getActiveAnalysis: () => activeAnalysis,
          applyFileAnalysisUpdate,
          readJsonBody,
          sendJson,
          sendError,
          options: options.mutationAudit,
        });
        if (handled) {
          return;
        }
      }

      if (pathname === "/api/runs" || pathname.startsWith("/api/runs/")) {
        const handled = await handleRunRoute(req, res, method, url, {
          runner,
          token,
          getActiveAnalysis: () => activeAnalysis,
          refreshActiveWorkspace,
          readJsonBody,
          sendJson,
          sendError,
          setSecurityHeaders,
          registerSseClose: (closeFn) => {
            openSseClosers.add(closeFn);
            return () => {
              openSseClosers.delete(closeFn);
            };
          },
        });
        if (handled) {
          return;
        }
      }

      if (method === "GET" && pathname === "/api/workspaces/recent") {
        sendJson(res, 200, store.list());
        return;
      }

      if (method === "DELETE" && pathname === "/api/workspaces/recent") {
        let targetPath = url.searchParams.get("path")?.trim() ?? "";
        if (targetPath.length === 0) {
          let rawBody: unknown;
          try {
            rawBody = await readJsonBody(req);
          } catch (error) {
            sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
            return;
          }
          if (typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)) {
            const candidate = (rawBody as Record<string, unknown>).path;
            if (typeof candidate === "string") {
              targetPath = candidate.trim();
            }
          }
        }

        if (targetPath.length === 0 || targetPath.includes("\0")) {
          sendError(
            res,
            400,
            "Invalid remove recent workspace request: non-empty 'path' is required.",
          );
          return;
        }

        const updated = store.remove(targetPath);
        sendJson(res, 200, updated);
        return;
      }

      if (method === "GET" && pathname === "/api/fs/directories") {
        const dirQuery = url.searchParams.get("path") ?? undefined;
        try {
          const listing = listDirectoriesSafe(dirQuery);
          sendJson(res, 200, listing);
        } catch (error) {
          if (error instanceof WorkspaceNotFoundError) {
            sendError(res, 404, error.message);
          } else if (error instanceof InvalidWorkspaceError) {
            sendError(res, 400, error.message);
          } else {
            throw error;
          }
        }
        return;
      }

      if (method === "POST" && pathname === "/api/fs/pick-directory") {
        let rawBody: unknown;
        try {
          rawBody = await readJsonBody(req);
        } catch (error) {
          sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
          return;
        }
        const parsed = parsePickDirectoryBody(rawBody);
        if (!parsed.ok) {
          sendError(res, 400, parsed.error);
          return;
        }
        const pickerResult = await pickNativeDirectory(
          {
            initialPath: parsed.value.initialPath ?? activeAnalysis?.workspacePath,
          },
          options.directoryPicker,
        );
        sendJson(res, 200, pickerResult);
        return;
      }

      if (method === "GET" && pathname === "/api/files") {
        if (activeAnalysis === null) {
          sendError(res, 404, "No active workspace selected.");
          return;
        }
        const files = filterAndSortFiles(activeAnalysis.files, url.searchParams);
        sendJson(res, 200, files);
        return;
      }

      if (method === "GET" && pathname === "/api/file") {
        const filePath = url.searchParams.get("path") ?? "";
        handleFileDetail(res, activeAnalysis, filePath);
        return;
      }

      // Catch raw traversal attempts targeting `/api/files/...` before URL normalization.
      if (method === "GET" && rawUrl.startsWith("/api/files/")) {
        if (hasRawPathTraversal(rawUrl)) {
          sendError(res, 403, "Requested path escapes the active workspace root.");
          return;
        }
        const encoded = pathname.slice("/api/files/".length);
        let decoded: string;
        try {
          decoded = decodeURIComponent(encoded);
        } catch {
          sendError(res, 400, "Malformed URI encoding in file path.");
          return;
        }
        handleFileDetail(res, activeAnalysis, decoded);
        return;
      }

      if (isApiRoute) {
        sendError(res, 404, `API endpoint not found: ${method} ${pathname}`);
        return;
      }

      // --- Static UI bundle & SPA fallback ---
      if (staticDir && existsSync(staticDir) && (method === "GET" || method === "HEAD")) {
        if (hasRawPathTraversal(rawUrl)) {
          sendError(res, 403, "Forbidden.");
          return;
        }

        const indexPath = path.join(staticDir, "index.html");
        const queryToken = url.searchParams.get(SESSION_TOKEN_QUERY_PARAM) ?? undefined;
        const hasValidQueryToken = tokensEqual(token, queryToken);
        const hasValidCookieToken = tokensEqual(token, extractSessionToken(req));

        if (pathname === "/" || pathname === "/index.html") {
          if (existsSync(indexPath)) {
            serveIndexHtml(res, indexPath, token, {
              includeToken: hasValidQueryToken || hasValidCookieToken,
              setCookie: hasValidQueryToken,
            });
            return;
          }
        }

        const candidate = resolveSafeStaticFilePath(staticDir, pathname);
        if (candidate !== null && existsSync(candidate)) {
          const fileStats = statSync(candidate);
          if (fileStats.isFile()) {
            const ext = path.extname(candidate).toLowerCase();
            const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
            const content = readFileSync(candidate);
            setSecurityHeaders(res);
            res.writeHead(200, {
              "Content-Type": contentType,
              "Content-Length": content.length,
              "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=3600",
            });
            res.end(method === "HEAD" ? undefined : content);
            return;
          }
        }

        if (existsSync(indexPath)) {
          serveIndexHtml(res, indexPath, token, {
            includeToken: hasValidQueryToken || hasValidCookieToken,
            setCookie: hasValidQueryToken,
          });
          return;
        }
      }

      sendError(res, 404, "Not found.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Internal server error.";
      if (!res.headersSent) {
        sendError(res, 500, message);
      } else {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, LOOPBACK_HOST);
  });

  const address = server.address() as AddressInfo;
  boundPort = address.port;
  const url = `http://${LOOPBACK_HOST}:${boundPort}`;
  const bootstrapUrl = `${url}/?${SESSION_TOKEN_QUERY_PARAM}=${encodeURIComponent(token)}`;

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise) {
      return closePromise;
    }
    closePromise = (async () => {
      for (const closeSse of [...openSseClosers]) {
        closeSse();
      }
      openSseClosers.clear();
      await runner.cancelAll();
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error);
            } else {
              resolve();
            }
          });
          server.closeAllConnections?.();
        });
      }
    })();
    return closePromise;
  };

  return {
    server,
    host: LOOPBACK_HOST,
    port: boundPort,
    url,
    bootstrapUrl,
    token,
    store,
    runner,
    getActiveAnalysis: () => activeAnalysis,
    close,
  };
}
