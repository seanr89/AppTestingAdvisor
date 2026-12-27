import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ConfigureTestingSetupResponse } from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ServerInstance, startServer } from "../app.js";

describe("POST /api/testing-setup/configure", () => {
  let tempDir: string;
  let server: ServerInstance | null = null;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-setup-route-"));
    mkdirSync(path.join(tempDir, "src"), { recursive: true });
    writeFileSync(
      path.join(tempDir, "package.json"),
      JSON.stringify({
        name: "bare-route-app",
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    );
    writeFileSync(path.join(tempDir, "src", "index.ts"), "export const x = 1;\n");
  });

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("rejects missing CSRF token and path traversal with 403", async () => {
    server = await startServer({ port: 0, workspacePath: tempDir });

    const unauth = await fetch(`${server.url}/api/testing-setup/configure`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspacePath: tempDir,
        category: "placeholder-test-script",
        projectPath: ".",
      }),
    });
    expect(unauth.status).toBe(403);

    const traversal = await fetch(`${server.url}/api/testing-setup/configure`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": server.token,
      },
      body: JSON.stringify({
        workspacePath: tempDir,
        category: "placeholder-test-script",
        projectPath: "../outside",
      }),
    });
    expect(traversal.status).toBe(403);
  });

  it("applies configuration and returns refreshed analysis with the gap cleared", async () => {
    server = await startServer({ port: 0, workspacePath: tempDir });

    const res = await fetch(`${server.url}/api/testing-setup/configure`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": server.token,
      },
      body: JSON.stringify({
        workspacePath: tempDir,
        category: "placeholder-test-script",
        projectPath: ".",
        ecosystem: "node-ts",
      }),
    });
    expect(res.status).toBe(200);

    const payload = (await res.json()) as ConfigureTestingSetupResponse;
    expect(payload.applied).toBe(true);
    expect(payload.modifiedFiles).toEqual(["package.json"]);
    expect(
      payload.analysis.testingSetupGaps.some((g) => g.category === "placeholder-test-script"),
    ).toBe(false);

    const pkg = JSON.parse(readFileSync(path.join(tempDir, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.test).toBe("vitest run");
  });
});
