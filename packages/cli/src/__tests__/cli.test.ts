import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PORT, parseCliArgs, runCli } from "../cli.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

describe("@ata/cli", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-cli-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("parses default options with no arguments", () => {
    const parsed = parseCliArgs([]);
    expect(parsed).toEqual({
      port: DEFAULT_PORT,
      reportPaths: [],
      openBrowser: true,
      help: false,
    });
  });

  it("parses repo path, port, repeatable --report, and --no-open", () => {
    const parsed = parseCliArgs([
      "./fixtures/polyglot-sample",
      "--port",
      "5050",
      "--report",
      "golden-reports/*",
      "-r",
      "coverage/lcov.info",
      "--no-open",
    ]);

    expect(parsed.workspacePath).toBe(path.resolve("./fixtures/polyglot-sample"));
    expect(parsed.port).toBe(5050);
    expect(parsed.reportPaths).toEqual(["golden-reports/*", "coverage/lcov.info"]);
    expect(parsed.openBrowser).toBe(false);
    expect(parsed.help).toBe(false);
  });

  it("rejects invalid port and extra positional arguments", () => {
    expect(() => parseCliArgs(["--port", "abc"])).toThrow(/Invalid --port/);
    expect(() => parseCliArgs(["--port", "70000"])).toThrow(/Invalid --port/);
    expect(() => parseCliArgs(["dir-a", "dir-b"])).toThrow(/at most one/);
  });

  it("prints help text without starting the server", async () => {
    const lines: string[] = [];
    const cli = await runCli(["--help"], {
      stdout: (line) => lines.push(line),
      registerSignalHandlers: false,
    });
    expect(cli.server).toBeUndefined();
    expect(lines.join("\n")).toContain("Usage:");
    await cli.cleanup();
  });

  it("starts server on 127.0.0.1 with --no-open and serves analyzed fixture", async () => {
    const lines: string[] = [];
    const openUrl = vi.fn();

    const cli = await runCli(
      [FIXTURE_DIR, "--port", "0", "--report", "golden-reports/*", "--no-open"],
      {
        stdout: (line) => lines.push(line),
        openUrl,
        storePath: path.join(tempDir, "workspaces.json"),
        registerSignalHandlers: false,
      },
    );

    try {
      expect(cli.server).toBeDefined();
      expect(cli.server?.host).toBe("127.0.0.1");
      expect(openUrl).not.toHaveBeenCalled();

      const output = lines.join("\n");
      expect(output).toContain(cli.server?.bootstrapUrl ?? "");

      const healthRes = await fetch(`${cli.server?.url}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as { ok: boolean; activeWorkspacePath?: string };
      expect(health.ok).toBe(true);
      expect(health.activeWorkspacePath).toBe(FIXTURE_DIR);
    } finally {
      await cli.cleanup();
    }
  });
});
