import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RunnerManager } from "@ata/core";
import type {
  RunCancelResponse,
  RunCommandsResponse,
  RunLogEvent,
  RunStartResponse,
} from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ServerInstance, startServer } from "../app.js";

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === "EPERM";
  }
}

async function waitForPidExit(pid: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return !isPidAlive(pid);
}

async function readSseEvents(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; contentType: string | null; events: RunLogEvent[] }> {
  const res = await fetch(url, { headers });
  const contentType = res.headers.get("content-type");
  if (!res.ok || !res.body) {
    return { status: res.status, contentType, events: [] };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: RunLogEvent[] = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    let sepIndex = buffer.indexOf("\n\n");
    while (sepIndex !== -1) {
      const frame = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      for (const line of frame.split("\n")) {
        if (line.startsWith("data:")) {
          events.push(JSON.parse(line.slice(5).trim()) as RunLogEvent);
        }
      }
      sepIndex = buffer.indexOf("\n\n");
    }
  }

  return { status: res.status, contentType, events };
}

describe("run routes & SSE streaming", () => {
  let tempDir: string;
  let workspaceDir: string;
  let storePath: string;
  let instance: ServerInstance;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-run-routes-test-"));
    workspaceDir = path.join(tempDir, "ws");
    storePath = path.join(tempDir, "workspaces.json");
    // Minimal workspace with one TS file so analyzeWorkspace runs quickly.
    const srcDir = path.join(workspaceDir, "src");
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(
      path.join(srcDir, "index.ts"),
      "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    writeFileSync(
      path.join(workspaceDir, "package.json"),
      JSON.stringify({ name: "tiny-ws", version: "1.0.0" }),
    );
    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath,
      runnerManager: new RunnerManager({ killGraceMs: 250 }),
    });
  });

  afterEach(async () => {
    await instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function selectWorkspace(): Promise<void> {
    const res = await fetch(`${instance.url}/api/workspace/select`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ path: workspaceDir }),
    });
    expect(res.status).toBe(200);
  }

  it("enforces session token and Origin checks on start, cancel, and SSE stream", async () => {
    await selectWorkspace();

    const noTokenStart = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `${process.execPath} -e "console.log('hi')"`,
      }),
    });
    expect(noTokenStart.status).toBe(403);

    const badOriginStart = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `${process.execPath} -e "console.log('hi')"`,
      }),
    });
    expect(badOriginStart.status).toBe(403);

    const startRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `${process.execPath} -e "setTimeout(() => console.log('done'), 50)"`,
      }),
    });
    expect(startRes.status).toBe(202);
    const started = (await startRes.json()) as RunStartResponse;

    const noTokenCancel = await fetch(`${instance.url}/api/runs/${started.runId}/cancel`, {
      method: "POST",
    });
    expect(noTokenCancel.status).toBe(403);

    const noTokenStream = await fetch(`${instance.url}/api/runs/${started.runId}/stream`);
    expect(noTokenStream.status).toBe(403);

    const badQueryTokenStream = await fetch(
      `${instance.url}/api/runs/${started.runId}/stream?token=wrong`,
    );
    expect(badQueryTokenStream.status).toBe(403);

    await instance.runner.waitForRun(started.runId);
  });

  it("rejects unsafe shell overrides, traversal paths, and concurrent runs (409)", async () => {
    await selectWorkspace();

    const unsafeRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: "vitest run; echo pwned",
      }),
    });
    expect(unsafeRes.status).toBe(400);

    const traversalRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        projectPath: "../outside",
        command: `${process.execPath} -e "console.log('hi')"`,
      }),
    });
    expect(traversalRes.status).toBe(403);

    const firstRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `${process.execPath} -e "setTimeout(() => {}, 30000)"`,
      }),
    });
    expect(firstRes.status).toBe(202);
    const first = (await firstRes.json()) as RunStartResponse;

    const secondRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `${process.execPath} -e "console.log('second')"`,
      }),
    });
    expect(secondRes.status).toBe(409);
    const conflict = (await secondRes.json()) as { error: string; activeRunId: string };
    expect(conflict.activeRunId).toBe(first.runId);

    await instance.runner.cancelRun(first.runId);
  });

  it("streams live SSE events via cookie or query token, replays history, and auto-refreshes analysis on exit 0", async () => {
    await selectWorkspace();
    const initialAnalyzedAt = instance.getActiveAnalysis()?.analyzedAt;
    expect(initialAnalyzedAt).toBeDefined();

    // Ensure analyzedAt timestamp advances cleanly.
    await new Promise((resolve) => setTimeout(resolve, 15));

    const startRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `${process.execPath} -e "setTimeout(() => { console.log('line-one'); console.error('err-one'); }, 40); setTimeout(() => { console.log('line-two'); }, 80);"`,
      }),
    });
    expect(startRes.status).toBe(202);
    const started = (await startRes.json()) as RunStartResponse;
    expect(started.status).toBe("running");

    // Subscribe live using ?token= query parameter.
    const liveStream = await readSseEvents(
      `${instance.url}/api/runs/${started.runId}/stream?token=${encodeURIComponent(instance.token)}`,
    );
    expect(liveStream.status).toBe(200);
    expect(liveStream.contentType).toContain("text/event-stream");
    expect(liveStream.events.some((e) => e.type === "status" && e.status === "running")).toBe(true);
    expect(liveStream.events.some((e) => e.type === "stdout" && e.line === "line-one")).toBe(true);
    expect(liveStream.events.some((e) => e.type === "stderr" && e.line === "err-one")).toBe(true);
    expect(liveStream.events.some((e) => e.type === "stdout" && e.line === "line-two")).toBe(true);
    expect(liveStream.events.at(-1)?.type).toBe("complete");
    expect(liveStream.events.at(-1)?.status).toBe("completed");
    expect(liveStream.events.at(-1)?.exitCode).toBe(0);

    // Auto-refresh must already be complete when SSE emits terminal `complete`.
    const refreshedAnalyzedAt = instance.getActiveAnalysis()?.analyzedAt;
    expect(refreshedAnalyzedAt).toBeDefined();
    expect(refreshedAnalyzedAt).not.toBe(initialAnalyzedAt);

    // Late subscriber using ata_token cookie receives full buffered replay and closes cleanly.
    const replayStream = await readSseEvents(`${instance.url}/api/runs/${started.runId}/stream`, {
      Cookie: `ata_token=${encodeURIComponent(instance.token)}`,
    });
    expect(replayStream.status).toBe(200);
    expect(replayStream.events).toEqual(liveStream.events);

    // GET /api/runs/:id returns completed snapshot.
    const statusRes = await fetch(`${instance.url}/api/runs/${started.runId}`);
    expect(statusRes.status).toBe(200);
    const snapshot = (await statusRes.json()) as {
      runId: string;
      status: string;
      exitCode: number;
    };
    expect(snapshot.runId).toBe(started.runId);
    expect(snapshot.status).toBe("completed");
    expect(snapshot.exitCode).toBe(0);
  });

  it("cancels active runs cleanly via POST /api/runs/:id/cancel and leaves zero orphans", async () => {
    await selectWorkspace();
    const pidFile = path.join(tempDir, "route-cancel.pid");
    const scriptPath = path.join(tempDir, "sleep.cjs");
    writeFileSync(
      scriptPath,
      "require('node:fs').writeFileSync(process.argv[2], String(process.pid)); console.log('sleeping'); setTimeout(() => {}, 60000);",
    );

    const startRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `"${process.execPath}" "${scriptPath}" "${pidFile}"`,
      }),
    });
    expect(startRes.status).toBe(202);
    const started = (await startRes.json()) as RunStartResponse;

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (instance.runner.getEvents(started.runId).some((e) => e.line === "sleeping")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    const cancelRes = await fetch(`${instance.url}/api/runs/${started.runId}/cancel`, {
      method: "POST",
      headers: { "X-ATA-Token": instance.token },
    });
    expect(cancelRes.status).toBe(200);
    const cancelPayload = (await cancelRes.json()) as RunCancelResponse;
    expect(cancelPayload).toEqual({ ok: true, runId: started.runId });

    const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    expect(await waitForPidExit(pid)).toBe(true);

    const statusRes = await fetch(`${instance.url}/api/runs/${started.runId}`);
    expect(statusRes.status).toBe(200);
    const snapshot = (await statusRes.json()) as { status: string; cancelled: boolean };
    expect(snapshot.status).toBe("cancelled");
    expect(snapshot.cancelled).toBe(true);
  });

  it("cancels active child runs and closes open SSE streams on server.close()", async () => {
    await selectWorkspace();
    const pidFile = path.join(tempDir, "close-cancel.pid");
    const scriptPath = path.join(tempDir, "hold.cjs");
    writeFileSync(
      scriptPath,
      "require('node:fs').writeFileSync(process.argv[2], String(process.pid)); console.log('holding'); setTimeout(() => {}, 60000);",
    );

    const startRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        command: `"${process.execPath}" "${scriptPath}" "${pidFile}"`,
      }),
    });
    expect(startRes.status).toBe(202);
    const started = (await startRes.json()) as RunStartResponse;

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (instance.runner.getEvents(started.runId).some((e) => e.line === "holding")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    // Open an SSE stream that stays open until server.close() shuts it down.
    const ssePromise = readSseEvents(
      `${instance.url}/api/runs/${started.runId}/stream?token=${encodeURIComponent(instance.token)}`,
    );
    await new Promise((resolve) => setTimeout(resolve, 30));

    await instance.close();
    const sseResult = await ssePromise;
    expect(sseResult.status).toBe(200);

    const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    expect(await waitForPidExit(pid)).toBe(true);
  });

  it("returns 404 for unknown run IDs and when no workspace is selected", async () => {
    const noWs = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ workspacePath: workspaceDir }),
    });
    expect(noWs.status).toBe(404);

    const getMissing = await fetch(`${instance.url}/api/runs/does-not-exist`);
    expect(getMissing.status).toBe(404);

    const cancelMissing = await fetch(`${instance.url}/api/runs/does-not-exist/cancel`, {
      method: "POST",
      headers: { "X-ATA-Token": instance.token },
    });
    expect(cancelMissing.status).toBe(404);

    const streamMissing = await fetch(
      `${instance.url}/api/runs/does-not-exist/stream?token=${encodeURIComponent(instance.token)}`,
    );
    expect(streamMissing.status).toBe(404);
  });

  it("falls back to a nested test project runner when projectPath points to its enclosing app", async () => {
    const appDir = path.join(workspaceDir, "app");
    const appTestsDir = path.join(appDir, "tests");
    mkdirSync(appTestsDir, { recursive: true });
    writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "outer-app" }));
    writeFileSync(
      path.join(appTestsDir, "package.json"),
      JSON.stringify({
        name: "outer-app-tests",
        private: true,
        scripts: { test: "node --test" },
      }),
    );
    writeFileSync(
      path.join(appTestsDir, "smoke.test.js"),
      "import test from 'node:test';\ntest('ok', () => {});\n",
    );

    await selectWorkspace();

    const startRes = await fetch(`${instance.url}/api/runs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: workspaceDir,
        ecosystem: "node-ts",
        projectPath: "app",
      }),
    });

    expect(startRes.status).toBe(202);
    const started = (await startRes.json()) as RunStartResponse;
    expect(started.command).toContain("node --test");
    const snapshot = instance.runner.getRun(started.runId);
    expect(snapshot?.cwd).toBe(appTestsDir);
  });

  it("exposes detected runner commands via GET /api/runs/commands for polyglot workspaces", async () => {
    const noWsRes = await fetch(`${instance.url}/api/runs/commands`);
    expect(noWsRes.status).toBe(404);

    const tsDir = path.join(workspaceDir, "ts-app");
    const dotnetDir = path.join(workspaceDir, "dotnet-api");
    mkdirSync(tsDir, { recursive: true });
    mkdirSync(dotnetDir, { recursive: true });
    writeFileSync(
      path.join(tsDir, "package.json"),
      JSON.stringify({ name: "ts-app", devDependencies: { vitest: "^3.0.0" } }),
    );
    writeFileSync(
      path.join(dotnetDir, "DotNetApi.Tests.csproj"),
      `<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />
    <PackageReference Include="xunit" Version="2.9.2" />
  </ItemGroup>
</Project>`,
    );

    await selectWorkspace();

    const commandsRes = await fetch(`${instance.url}/api/runs/commands`);
    expect(commandsRes.status).toBe(200);
    const payload = (await commandsRes.json()) as RunCommandsResponse;
    expect(payload.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ecosystem: "node-ts",
          projectPath: "ts-app",
          label: "Vitest coverage (ts-app)",
          displayCommand: "npx vitest run --coverage",
        }),
        expect.objectContaining({
          ecosystem: "dotnet",
          projectPath: "dotnet-api",
          label: "dotnet test coverage (DotNetApi.Tests)",
          displayCommand: expect.stringContaining("dotnet test DotNetApi.Tests.csproj"),
        }),
      ]),
    );
  });
});
