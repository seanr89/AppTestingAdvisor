// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HttpTransportClient,
  readBootstrapToken,
  SESSION_TOKEN_HEADER,
  type TransportError,
} from "./http-client";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  document.head.innerHTML = "";
  window.history.replaceState({}, "", "/");
});

describe("readBootstrapToken", () => {
  it("reads token from meta[name=ata-token] before query string", () => {
    const meta = document.createElement("meta");
    meta.name = "ata-token";
    meta.content = "meta-secret-123";
    document.head.appendChild(meta);
    window.history.replaceState({}, "", "/?token=query-secret-456");

    expect(readBootstrapToken(document, window.location)).toBe("meta-secret-123");
  });

  it("falls back to ?token= query parameter when meta tag is absent", () => {
    window.history.replaceState({}, "", "/?token=query-only-789");
    expect(readBootstrapToken(document, window.location)).toBe("query-only-789");
  });

  it("returns null when no bootstrap token is present", () => {
    expect(readBootstrapToken(document, window.location)).toBeNull();
  });
});

describe("HttpTransportClient", () => {
  it("attaches X-ATA-Token header on mutating selectWorkspace requests using meta token", async () => {
    const meta = document.createElement("meta");
    meta.name = "ata-token";
    meta.content = "session-token-abc";
    document.head.appendChild(meta);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        schemaVersion: "1.0.0",
        workspacePath: "/repo",
        workspaceName: "repo",
        analyzedAt: "2026-12-26T00:00:00.000Z",
        isGitRepo: true,
        ecosystems: ["node-ts"],
        reports: [],
        summary: {
          totalFiles: 0,
          excludedFiles: 0,
          staleFileCount: 0,
          diffFileCount: 0,
          totalLines: 0,
          coveredLines: 0,
          lineCoveragePct: 0,
          totalBranches: 0,
          coveredBranches: 0,
          branchCoveragePct: 0,
          highRiskSymbolCount: 0,
          untestedErrorPathCount: 0,
          zeroCoverageExportCount: 0,
          survivingMutantCount: 0,
          totalAdvisories: 0,
          ecosystems: ["node-ts"],
        },
        files: [],
        warnings: [],
        testingSetupGaps: [],
      }),
    );

    const client = new HttpTransportClient({ fetchFn: fetchMock });
    await client.selectWorkspace({ path: "/repo" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/workspace/select");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string> | undefined;
    expect(headers?.[SESSION_TOKEN_HEADER]).toBe("session-token-abc");
    expect(init?.body).toBe(JSON.stringify({ path: "/repo" }));
  });

  it("encodes query parameters cleanly for getFileDetail, listDirectories, and getAnalysis", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));

    const client = new HttpTransportClient({
      baseUrl: "http://127.0.0.1:4173",
      token: "explicit-tok",
      fetchFn: fetchMock,
    });

    await client.listDirectories({ path: "/tmp/my repos" });
    await client.getAnalysis("/repo", { diffOnly: true });
    await client.getFileDetail("/repo", "src/auth/token service.ts");

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://127.0.0.1:4173/api/fs/directories?path=%2Ftmp%2Fmy+repos",
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe("http://127.0.0.1:4173/api/workspace?diffOnly=true");
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      "http://127.0.0.1:4173/api/file?path=src%2Fauth%2Ftoken+service.ts",
    );
  });

  it("throws TransportError with parsed server error message and HTTP status", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: "No active workspace selected." }, 404));

    const client = new HttpTransportClient({ fetchFn: fetchMock });

    await expect(client.getAnalysis("")).rejects.toMatchObject({
      name: "TransportError",
      status: 404,
      message: "No active workspace selected.",
    } satisfies Partial<TransportError>);
  });

  it("attaches X-ATA-Token header and hits aligned server routes for runs and export", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(jsonResponse({ ok: true })));

    const client = new HttpTransportClient({
      token: "mut-tok-99",
      fetchFn: fetchMock,
    });

    await client.startCoverageRun({ workspacePath: "/repo", ecosystem: "node-ts" });
    await client.startMutationAudit({
      workspacePath: "/repo",
      filePath: "src/index.ts",
      ecosystem: "node-ts",
    });
    await client.cancelRun("run/123");
    await client.exportArtifact({ workspacePath: "/repo", format: "markdown" });

    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/runs");
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ workspacePath: "/repo", ecosystem: "node-ts", mode: "coverage" }),
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/mutation-audit");
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({
        workspacePath: "/repo",
        filePath: "src/index.ts",
        ecosystem: "node-ts",
      }),
    );
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/runs/run%2F123/cancel");
    expect(fetchMock.mock.calls[3]?.[0]).toBe("/api/export");

    for (const call of fetchMock.mock.calls) {
      const init = call[1];
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string> | undefined;
      expect(headers?.[SESSION_TOKEN_HEADER]).toBe("mut-tok-99");
    }
  });

  it("posts to /api/testing-setup/configure with session token", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ applied: true, summary: "Configured" }));

    const client = new HttpTransportClient({ token: "tok-setup", fetchFn: fetchMock });
    await client.configureTestingSetup({
      workspacePath: "/repo",
      category: "missing-dotnet-test-project",
      projectPath: "dotnet-api",
      ecosystem: "dotnet",
    });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("/api/testing-setup/configure");
    expect(init?.method).toBe("POST");
    const headers = init?.headers as Record<string, string> | undefined;
    expect(headers?.[SESSION_TOKEN_HEADER]).toBe("tok-setup");
    expect(init?.body).toBe(
      JSON.stringify({
        workspacePath: "/repo",
        category: "missing-dotnet-test-project",
        projectPath: "dotnet-api",
        ecosystem: "dotnet",
      }),
    );
  });

  it("subscribes to /api/runs/:id/stream and closes cleanly after terminal SSE event", () => {
    class FakeEventSource {
      static latest: FakeEventSource | null = null;
      readonly url: string;
      readonly init: EventSourceInit | undefined;
      onmessage: ((event: MessageEvent<string>) => void) | null = null;
      onerror: (() => void) | null = null;
      closed = false;

      constructor(url: string | URL, init?: EventSourceInit) {
        this.url = String(url);
        this.init = init;
        FakeEventSource.latest = this;
      }

      close() {
        this.closed = true;
      }
    }

    const client = new HttpTransportClient({
      baseUrl: "http://127.0.0.1:4173",
      token: "sse-tok-1",
      EventSourceCtor: FakeEventSource as unknown as typeof EventSource,
    });

    const onEvent = vi.fn();
    const onError = vi.fn();
    const unsubscribe = client.subscribeRunLogs("run-42", onEvent, onError);

    const es = FakeEventSource.latest;
    expect(es?.url).toBe("http://127.0.0.1:4173/api/runs/run-42/stream?token=sse-tok-1");
    expect(es?.init).toEqual({ withCredentials: true });

    es?.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          runId: "run-42",
          type: "stdout",
          timestamp: "2026-12-26T00:00:01.000Z",
          line: "Running tests...",
        }),
      }),
    );
    expect(es?.closed).toBe(false);

    es?.onmessage?.(
      new MessageEvent("message", {
        data: JSON.stringify({
          runId: "run-42",
          type: "complete",
          timestamp: "2026-12-26T00:00:02.000Z",
          status: "completed",
          exitCode: 0,
        }),
      }),
    );
    expect(es?.closed).toBe(true);

    // Late error after terminal close should not trigger onError
    es?.onerror?.();
    expect(onError).not.toHaveBeenCalled();
    expect(onEvent).toHaveBeenCalledTimes(2);

    unsubscribe();
  });

  it("posts initialPath and X-ATA-Token to /api/fs/pick-directory", async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ cancelled: false, path: "/Users/dev/App" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const client = new HttpTransportClient({ token: "pick-tok", fetchFn });
    const result = await client.pickDirectory({ initialPath: "/Users/dev" });

    expect(result).toEqual({ cancelled: false, path: "/Users/dev/App" });
    const firstCall = fetchFn.mock.calls[0];
    expect(firstCall?.[0]).toBe("/api/fs/pick-directory");
    expect(firstCall?.[1]?.method).toBe("POST");
    expect(firstCall?.[1]?.body).toBe(JSON.stringify({ initialPath: "/Users/dev" }));
    expect((firstCall?.[1]?.headers as Record<string, string>)?.[SESSION_TOKEN_HEADER]).toBe(
      "pick-tok",
    );
  });

  it("sends DELETE with encoded path and X-ATA-Token for removeRecentWorkspace", async () => {
    const remaining = [
      {
        path: "/Users/dev/keep",
        name: "keep",
        lastOpenedAt: "2026-12-28T10:00:00.000Z",
        ecosystems: ["node-ts"],
      },
    ];
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(remaining));

    const client = new HttpTransportClient({ token: "del-tok", fetchFn });
    const result = await client.removeRecentWorkspace("/Users/dev/old repo");

    expect(result).toEqual(remaining);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe("/api/workspaces/recent?path=%2FUsers%2Fdev%2Fold+repo");
    expect(init?.method).toBe("DELETE");
    expect((init?.headers as Record<string, string>)?.[SESSION_TOKEN_HEADER]).toBe("del-tok");
  });

  it("fetches detected runner commands via GET /api/runs/commands and forwards projectPath/command on startCoverageRun", async () => {
    const commands = [
      {
        label: "Vitest coverage (ts-app)",
        ecosystem: "node-ts" as const,
        projectPath: "ts-app",
        displayCommand: "npx vitest run --coverage",
      },
      {
        label: "dotnet test coverage (dotnet-api)",
        ecosystem: "dotnet" as const,
        projectPath: "dotnet-api",
        displayCommand: 'dotnet test DotNetApi.sln "--collect:XPlat Code Coverage"',
      },
    ];
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ commands }))
      .mockResolvedValueOnce(
        jsonResponse({
          runId: "run-99",
          command: "npx vitest run --coverage",
          status: "running",
          startedAt: "2026-12-28T10:00:00.000Z",
        }),
      );

    const client = new HttpTransportClient({ token: "run-tok", fetchFn });
    const listed = await client.listRunnerCommands("/repo");
    expect(listed).toEqual(commands);
    expect(fetchFn.mock.calls[0]?.[0]).toBe("/api/runs/commands");
    expect(fetchFn.mock.calls[0]?.[1]?.method).toBe("GET");

    await client.startCoverageRun({
      workspacePath: "/repo",
      ecosystem: "node-ts",
      projectPath: "ts-app",
      command: "npx vitest run --coverage",
    });
    expect(fetchFn.mock.calls[1]?.[0]).toBe("/api/runs");
    expect(fetchFn.mock.calls[1]?.[1]?.body).toBe(
      JSON.stringify({
        workspacePath: "/repo",
        ecosystem: "node-ts",
        projectPath: "ts-app",
        command: "npx vitest run --coverage",
        mode: "coverage",
      }),
    );
  });
});
