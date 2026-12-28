import type {
  ConfigureTestingSetupRequest,
  ConfigureTestingSetupResponse,
  DetectedRunnerCommand,
  DirectoryListRequest,
  DirectoryListResponse,
  ExportRequest,
  ExportResponse,
  FileDetailResponse,
  HealthResponse,
  MutationAuditRequest,
  MutationAuditResponse,
  PickDirectoryRequest,
  PickDirectoryResponse,
  RecentWorkspace,
  RunCancelResponse,
  RunCommandsResponse,
  RunLogEvent,
  RunStartRequest,
  RunStartResponse,
  TransportClient,
  WorkspaceAnalysis,
  WorkspaceSelectRequest,
} from "@ata/shared";

export const SESSION_TOKEN_HEADER = "X-ATA-Token";
export const SESSION_TOKEN_META_NAME = "ata-token";
export const SESSION_TOKEN_QUERY_PARAM = "token";

export class TransportError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = "TransportError";
    this.status = status;
    this.url = url;
  }
}

export interface HttpTransportClientOptions {
  /** Base origin/URL for API requests (defaults to relative paths on current origin). */
  baseUrl?: string;
  /** Explicit session token override (otherwise read from `<meta name="ata-token">` or `?token=`). */
  token?: string;
  /** Custom fetch implementation for tests or alternative runtimes. */
  fetchFn?: typeof fetch;
  /** Custom EventSource constructor for tests. */
  EventSourceCtor?: typeof EventSource;
}

/**
 * Reads the bootstrap session token injected by `@ata/server` into `<meta name="ata-token">`
 * or passed via `?token=` query parameter.
 */
export function readBootstrapToken(doc?: Document, loc?: Pick<Location, "search">): string | null {
  const targetDoc = doc ?? (typeof document !== "undefined" ? document : undefined);
  const meta = targetDoc?.querySelector(`meta[name="${SESSION_TOKEN_META_NAME}"]`);
  const metaContent = meta?.getAttribute("content")?.trim();
  if (metaContent && metaContent.length > 0) {
    return metaContent;
  }

  const targetLoc = loc ?? (typeof window !== "undefined" ? window.location : undefined);
  if (targetLoc?.search) {
    const params = new URLSearchParams(targetLoc.search);
    const queryToken = params.get(SESSION_TOKEN_QUERY_PARAM)?.trim();
    if (queryToken && queryToken.length > 0) {
      return queryToken;
    }
  }

  return null;
}

async function parseErrorMessage(response: Response): Promise<string> {
  const fallback = `Request failed with status ${response.status} ${response.statusText}`.trim();
  try {
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const data = (await response.json()) as { error?: unknown; message?: unknown };
      if (typeof data.error === "string" && data.error.trim().length > 0) {
        return data.error;
      }
      if (typeof data.message === "string" && data.message.trim().length > 0) {
        return data.message;
      }
    } else {
      const text = (await response.text()).trim();
      if (text.length > 0) {
        return text;
      }
    }
  } catch {
    // Fall back to HTTP status text.
  }
  return fallback;
}

/**
 * Localhost HTTP/SSE implementation of `@ata/shared`'s {@link TransportClient}.
 * All `@ata/ui` components interact strictly with the `TransportClient` interface.
 */
export class HttpTransportClient implements TransportClient {
  private readonly baseUrl: string;
  private readonly explicitToken: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly EventSourceCtor: typeof EventSource | undefined;

  constructor(options: HttpTransportClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
    this.explicitToken = options.token?.trim() || undefined;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.EventSourceCtor =
      options.EventSourceCtor ?? (typeof EventSource !== "undefined" ? EventSource : undefined);
  }

  private getToken(): string | null {
    return this.explicitToken ?? readBootstrapToken();
  }

  private buildUrl(pathname: string, params?: Record<string, string | undefined>): string {
    const search = new URLSearchParams();
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value.length > 0) {
          search.set(key, value);
        }
      }
    }
    const qs = search.toString();
    const pathWithQuery = qs.length > 0 ? `${pathname}?${qs}` : pathname;
    return `${this.baseUrl}${pathWithQuery}`;
  }

  private async request<T>(
    method: "GET" | "POST" | "DELETE",
    pathname: string,
    options: {
      params?: Record<string, string | undefined>;
      body?: unknown;
      mutating?: boolean;
    } = {},
  ): Promise<T> {
    const url = this.buildUrl(pathname, options.params);
    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    const token = this.getToken();
    if (token) {
      headers[SESSION_TOKEN_HEADER] = token;
    }

    const init: RequestInit = {
      method,
      headers,
      credentials: "same-origin",
    };

    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }

    const response = await this.fetchFn(url, init);
    if (!response.ok) {
      const message = await parseErrorMessage(response);
      throw new TransportError(message, response.status, url);
    }

    return (await response.json()) as T;
  }

  getHealth(): Promise<HealthResponse> {
    return this.request<HealthResponse>("GET", "/api/health");
  }

  listRecentWorkspaces(): Promise<RecentWorkspace[]> {
    return this.request<RecentWorkspace[]>("GET", "/api/workspaces/recent");
  }

  removeRecentWorkspace(workspacePath: string): Promise<RecentWorkspace[]> {
    return this.request<RecentWorkspace[]>("DELETE", "/api/workspaces/recent", {
      params: { path: workspacePath },
      mutating: true,
    });
  }

  listDirectories(request?: DirectoryListRequest): Promise<DirectoryListResponse> {
    return this.request<DirectoryListResponse>("GET", "/api/fs/directories", {
      params: { path: request?.path },
    });
  }

  pickDirectory(request?: PickDirectoryRequest): Promise<PickDirectoryResponse> {
    return this.request<PickDirectoryResponse>("POST", "/api/fs/pick-directory", {
      body: request ?? {},
      mutating: true,
    });
  }

  selectWorkspace(request: WorkspaceSelectRequest): Promise<WorkspaceAnalysis> {
    return this.request<WorkspaceAnalysis>("POST", "/api/workspace/select", {
      body: request,
      mutating: true,
    });
  }

  getAnalysis(
    _workspacePath: string,
    options?: { diffOnly?: boolean },
  ): Promise<WorkspaceAnalysis> {
    return this.request<WorkspaceAnalysis>("GET", "/api/workspace", {
      params: {
        diffOnly: options?.diffOnly ? "true" : undefined,
      },
    });
  }

  getFileDetail(_workspacePath: string, filePath: string): Promise<FileDetailResponse> {
    return this.request<FileDetailResponse>("GET", "/api/file", {
      params: { path: filePath },
    });
  }

  async listRunnerCommands(_workspacePath: string): Promise<DetectedRunnerCommand[]> {
    const response = await this.request<RunCommandsResponse>("GET", "/api/runs/commands");
    return response.commands;
  }

  startCoverageRun(request: RunStartRequest): Promise<RunStartResponse> {
    return this.request<RunStartResponse>("POST", "/api/runs", {
      body: {
        ...request,
        mode: request.mode ?? "coverage",
      },
      mutating: true,
    });
  }

  startMutationAudit(request: MutationAuditRequest): Promise<MutationAuditResponse> {
    return this.request<MutationAuditResponse>("POST", "/api/mutation-audit", {
      body: request,
      mutating: true,
    });
  }

  cancelRun(runId: string): Promise<RunCancelResponse> {
    return this.request<RunCancelResponse>(
      "POST",
      `/api/runs/${encodeURIComponent(runId)}/cancel`,
      {
        mutating: true,
      },
    );
  }

  subscribeRunLogs(
    runId: string,
    onEvent: (event: RunLogEvent) => void,
    onError?: (error: Error) => void,
  ): () => void {
    if (!this.EventSourceCtor) {
      onError?.(new Error("Server-Sent Events (EventSource) are unavailable in this environment."));
      return () => {};
    }

    const token = this.getToken();
    const url = this.buildUrl(`/api/runs/${encodeURIComponent(runId)}/stream`, {
      token: token ?? undefined,
    });
    const source = new this.EventSourceCtor(url, { withCredentials: true });
    let closedByClient = false;
    let receivedTerminal = false;

    const closeSource = (): void => {
      if (closedByClient) {
        return;
      }
      closedByClient = true;
      source.close();
    };

    source.onmessage = (messageEvent: MessageEvent<string>) => {
      try {
        const parsed = JSON.parse(messageEvent.data) as RunLogEvent;
        const isTerminal =
          parsed.type === "complete" ||
          (parsed.type === "error" &&
            (parsed.status === "failed" ||
              parsed.status === "cancelled" ||
              parsed.status === "completed"));
        if (isTerminal) {
          receivedTerminal = true;
        }
        onEvent(parsed);
        if (isTerminal) {
          closeSource();
        }
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error("Failed to parse run log event."));
      }
    };

    source.onerror = () => {
      if (closedByClient || receivedTerminal) {
        return;
      }
      onError?.(new Error(`Lost connection to run log stream for ${runId}.`));
    };

    return closeSource;
  }

  exportArtifact(request: ExportRequest): Promise<ExportResponse> {
    return this.request<ExportResponse>("POST", "/api/export", {
      body: request,
      mutating: true,
    });
  }

  configureTestingSetup(
    request: ConfigureTestingSetupRequest,
  ): Promise<ConfigureTestingSetupResponse> {
    return this.request<ConfigureTestingSetupResponse>("POST", "/api/testing-setup/configure", {
      body: request,
      mutating: true,
    });
  }
}
