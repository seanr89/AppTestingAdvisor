import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceAnalysisSchema } from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ServerInstance, startServer } from "../app.js";
import type { ExportResponseWithMime } from "../export-handler.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

describe("POST /api/export", () => {
  let tempDir: string;
  let storePath: string;
  let instance: ServerInstance;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-export-test-"));
    storePath = path.join(tempDir, "workspaces.json");
    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath,
    });
  });

  afterEach(async () => {
    await instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function selectFixtureWorkspace(): Promise<void> {
    const res = await fetch(`${instance.url}/api/workspace/select`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        path: FIXTURE_DIR,
        reportPaths: ["golden-reports/*"],
      }),
    });
    expect(res.status).toBe(200);
  }

  it("enforces session token and Origin security on POST /api/export", async () => {
    await selectFixtureWorkspace();

    const noToken = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspacePath: FIXTURE_DIR, format: "markdown" }),
    });
    expect(noToken.status).toBe(403);

    const badToken = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": "wrong-token",
      },
      body: JSON.stringify({ workspacePath: FIXTURE_DIR, format: "markdown" }),
    });
    expect(badToken.status).toBe(403);

    const badOrigin = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ workspacePath: FIXTURE_DIR, format: "markdown" }),
    });
    expect(badOrigin.status).toBe(403);
  });

  it("returns 404 when no workspace is active and 400 on invalid requests", async () => {
    const noWorkspace = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ workspacePath: FIXTURE_DIR, format: "markdown" }),
    });
    expect(noWorkspace.status).toBe(404);

    await selectFixtureWorkspace();

    const badFormat = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ workspacePath: FIXTURE_DIR, format: "pdf" }),
    });
    expect(badFormat.status).toBe(400);

    const missingFile = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ workspacePath: FIXTURE_DIR, format: "agent-prompt" }),
    });
    expect(missingFile.status).toBe(400);
  });

  it("exports markdown checklist and formatted JSON for polyglot-sample", async () => {
    await selectFixtureWorkspace();

    const mdRes = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: FIXTURE_DIR,
        format: "markdown",
      }),
    });
    expect(mdRes.status).toBe(200);
    const mdPayload = (await mdRes.json()) as ExportResponseWithMime;
    expect(mdPayload.format).toBe("markdown");
    expect(mdPayload.filename).toBe("ata-review-checklist.md");
    expect(mdPayload.mimeType).toBe("text/markdown; charset=utf-8");
    expect(mdPayload.content).toContain("# AppTestingAdvisor Review Checklist");
    expect(mdPayload.content).toContain("- [ ]");
    expect(mdPayload.content).toContain("ts-app/src/admin-route.ts");
    expect(mdPayload.content).toContain("dotnet-api/src/DotNetApi/OrdersController.cs");

    const jsonRes = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: FIXTURE_DIR,
        format: "json",
      }),
    });
    expect(jsonRes.status).toBe(200);
    const jsonPayload = (await jsonRes.json()) as ExportResponseWithMime;
    expect(jsonPayload.format).toBe("json");
    expect(jsonPayload.filename).toBe("ata-analysis.json");
    expect(jsonPayload.mimeType).toBe("application/json; charset=utf-8");
    const parsed = WorkspaceAnalysisSchema.parse(JSON.parse(jsonPayload.content));
    expect(parsed.files).toHaveLength(10);
  });

  it("exports targeted agent prompts with real TS Vitest and .NET xUnit linked test snippets", async () => {
    await selectFixtureWorkspace();

    const tsRes = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: FIXTURE_DIR,
        format: "agent-prompt",
        filePath: "ts-app/src/discount-policy.ts",
      }),
    });
    expect(tsRes.status).toBe(200);
    const tsPayload = (await tsRes.json()) as ExportResponseWithMime;
    expect(tsPayload.format).toBe("agent-prompt");
    expect(tsPayload.mimeType).toBe("text/markdown; charset=utf-8");
    expect(Buffer.byteLength(tsPayload.content, "utf8")).toBeLessThan(4096);
    expect(tsPayload.content).toContain("Framework: **Vitest**");
    expect(tsPayload.content).toContain("calculateDiscount");
    expect(tsPayload.content).toContain("ts-app/tests/discount-policy.test.ts");

    const csRes = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: FIXTURE_DIR,
        format: "agent-prompt",
        filePath: "dotnet-api/src/DotNetApi/OrderProcessor.cs",
      }),
    });
    expect(csRes.status).toBe(200);
    const csPayload = (await csRes.json()) as ExportResponseWithMime;
    expect(csPayload.format).toBe("agent-prompt");
    expect(Buffer.byteLength(csPayload.content, "utf8")).toBeLessThan(4096);
    expect(csPayload.content).toContain("Framework: **xUnit**");
    expect(csPayload.content).toContain("InvalidOperationException");
    expect(csPayload.content).toContain("OrderProcessorTests.cs");
  });

  it("rejects path traversal attempts with 403", async () => {
    await selectFixtureWorkspace();

    for (const badPath of ["../package.json", "../../etc/passwd", "/etc/passwd"]) {
      const res = await fetch(`${instance.url}/api/export`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ATA-Token": instance.token,
        },
        body: JSON.stringify({
          workspacePath: FIXTURE_DIR,
          format: "agent-prompt",
          filePath: badPath,
        }),
      });
      expect(res.status, `expected 403 for ${badPath}`).toBe(403);
    }

    const mdTraversal = await fetch(`${instance.url}/api/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: FIXTURE_DIR,
        format: "markdown",
        filePath: "../README.md",
      }),
    });
    expect(mdTraversal.status).toBe(403);
  });
});
