import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ServerInstance, startServer } from "../app.js";
import {
  type PickerCommandRunner,
  parsePickDirectoryBody,
  pickNativeDirectory,
} from "../directory-picker.js";

describe("parsePickDirectoryBody", () => {
  it("accepts empty/null bodies and valid string initialPath", () => {
    expect(parsePickDirectoryBody(undefined)).toEqual({ ok: true, value: {} });
    expect(parsePickDirectoryBody({})).toEqual({ ok: true, value: {} });
    expect(parsePickDirectoryBody({ initialPath: "  /tmp/repo  " })).toEqual({
      ok: true,
      value: { initialPath: "/tmp/repo" },
    });
  });

  it("rejects non-objects, non-strings, and null bytes", () => {
    expect(parsePickDirectoryBody("bad").ok).toBe(false);
    expect(parsePickDirectoryBody({ initialPath: 123 }).ok).toBe(false);
    expect(parsePickDirectoryBody({ initialPath: "/tmp/a\0b" }).ok).toBe(false);
  });
});

describe("pickNativeDirectory", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ata-picker-"));
    tempDirs.push(dir);
    return dir;
  }

  it("invokes osascript safely on macOS and strips trailing slash", async () => {
    const initialDir = makeTempDir();
    const runner = vi.fn<PickerCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: "/Users/dev/repos/MyApp/\n",
      stderr: "",
    });

    const result = await pickNativeDirectory(
      { initialPath: initialDir },
      { platform: "darwin", runner },
    );

    expect(result).toEqual({ cancelled: false, path: "/Users/dev/repos/MyApp" });
    expect(runner).toHaveBeenCalledTimes(1);
    const firstCall = runner.mock.calls[0];
    expect(firstCall?.[0]).toBe("osascript");
    expect(firstCall?.[1]).toContain("--");
    expect(firstCall?.[1]).toContain(initialDir);
  });

  it("treats macOS User canceled (-128) cleanly as cancelled without error", async () => {
    const runner = vi.fn<PickerCommandRunner>().mockResolvedValue({
      exitCode: 1,
      stdout: "",
      stderr: "execution error: User canceled. (-128)",
    });

    const result = await pickNativeDirectory({}, { platform: "darwin", runner });
    expect(result).toEqual({ cancelled: true });
  });

  it("passes initialPath via env var on Windows PowerShell", async () => {
    const initialDir = makeTempDir();
    const runner = vi.fn<PickerCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: "C:\\repos\\MyApp\\",
      stderr: "",
    });

    const result = await pickNativeDirectory(
      { initialPath: initialDir },
      { platform: "win32", runner, env: {} },
    );

    expect(result).toEqual({ cancelled: false, path: "C:\\repos\\MyApp" });
    const firstCall = runner.mock.calls[0];
    expect(firstCall?.[0]).toBe("powershell.exe");
    expect(firstCall?.[1]).toContain("-STA");
    expect(firstCall?.[2]?.env?.ATA_INITIAL_DIR).toBe(initialDir);
  });

  it("falls back from zenity to kdialog on Linux and handles missing binaries", async () => {
    const runner = vi
      .fn<PickerCommandRunner>()
      .mockResolvedValueOnce({ exitCode: null, stdout: "", stderr: "", errorCode: "ENOENT" })
      .mockResolvedValueOnce({ exitCode: 0, stdout: "/home/dev/repo\n", stderr: "" });

    const result = await pickNativeDirectory(
      {},
      { platform: "linux", env: { DISPLAY: ":0" }, runner },
    );
    expect(result).toEqual({ cancelled: false, path: "/home/dev/repo" });
    expect(runner.mock.calls[0]?.[0]).toBe("zenity");
    expect(runner.mock.calls[1]?.[0]).toBe("kdialog");

    const missingRunner = vi
      .fn<PickerCommandRunner>()
      .mockResolvedValue({ exitCode: null, stdout: "", stderr: "", errorCode: "ENOENT" });
    const unavailable = await pickNativeDirectory(
      {},
      { platform: "linux", env: { DISPLAY: ":0" }, runner: missingRunner },
    );
    expect(unavailable.cancelled).toBe(true);
    expect(unavailable.unavailable).toBe(true);
    expect(unavailable.reason).toContain("zenity");
  });

  it("returns unavailable immediately on headless Linux without DISPLAY", async () => {
    const runner = vi.fn<PickerCommandRunner>();
    const result = await pickNativeDirectory({}, { platform: "linux", env: {}, runner });
    expect(result.cancelled).toBe(true);
    expect(result.unavailable).toBe(true);
    expect(runner).not.toHaveBeenCalled();
  });
});

describe("POST /api/fs/pick-directory", () => {
  let instance: ServerInstance | undefined;
  let tempDir: string | undefined;

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = undefined;
    }
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  it("enforces token guard and returns picker result cleanly", async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-picker-srv-"));
    const runner = vi.fn<PickerCommandRunner>().mockResolvedValue({
      exitCode: 0,
      stdout: `${tempDir}\n`,
      stderr: "",
    });

    instance = await startServer({
      port: 0,
      storePath: path.join(tempDir, "workspaces.json"),
      directoryPicker: { platform: "darwin", runner },
    });

    const unauth = await fetch(`${instance.url}/api/fs/pick-directory`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(unauth.status).toBe(403);

    const badBody = await fetch(`${instance.url}/api/fs/pick-directory`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ initialPath: 42 }),
    });
    expect(badBody.status).toBe(400);

    const okRes = await fetch(`${instance.url}/api/fs/pick-directory`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ initialPath: tempDir }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ cancelled: false, path: tempDir });
  });
});
