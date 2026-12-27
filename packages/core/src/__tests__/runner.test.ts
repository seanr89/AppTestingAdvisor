import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RunLogEvent } from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectWorkspace } from "../detector.js";
import {
  detectRunnerCommands,
  parseCommandOverride,
  RunAlreadyActiveError,
  RunnerManager,
  UnsafeCommandError,
} from "../runner.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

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

describe("detectRunnerCommands", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-runner-detect-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("detects vitest, jest, and c8 node-ts commands", () => {
    const vitestDir = path.join(tempDir, "pkg-vitest");
    const jestDir = path.join(tempDir, "pkg-jest");
    const c8Dir = path.join(tempDir, "pkg-c8");
    const c8ScriptDir = path.join(tempDir, "pkg-c8-script");
    const plainDir = path.join(tempDir, "pkg-plain");

    for (const dir of [vitestDir, jestDir, c8Dir, c8ScriptDir, plainDir]) {
      mkdirSync(dir, { recursive: true });
    }

    writeFileSync(
      path.join(vitestDir, "package.json"),
      JSON.stringify({ name: "vitest-app", devDependencies: { vitest: "^3.0.0" } }),
    );
    writeFileSync(
      path.join(jestDir, "package.json"),
      JSON.stringify({ name: "jest-app", devDependencies: { jest: "^29.0.0" } }),
    );
    writeFileSync(
      path.join(c8Dir, "package.json"),
      JSON.stringify({
        name: "c8-app",
        devDependencies: { c8: "^10.0.0" },
        scripts: { test: "node --test" },
      }),
    );
    writeFileSync(
      path.join(c8ScriptDir, "package.json"),
      JSON.stringify({
        name: "c8-script-app",
        scripts: { "test:coverage": "c8 --reporter=lcov node --test" },
      }),
    );
    writeFileSync(path.join(plainDir, "package.json"), JSON.stringify({ name: "plain-app" }));

    const commands = detectRunnerCommands(tempDir, [
      { path: "pkg-vitest", name: "vitest-app", ecosystem: "node-ts", manifests: ["package.json"] },
      { path: "pkg-jest", name: "jest-app", ecosystem: "node-ts", manifests: ["package.json"] },
      { path: "pkg-c8", name: "c8-app", ecosystem: "node-ts", manifests: ["package.json"] },
      {
        path: "pkg-c8-script",
        name: "c8-script-app",
        ecosystem: "node-ts",
        manifests: ["package.json"],
      },
      { path: "pkg-plain", name: "plain-app", ecosystem: "node-ts", manifests: ["package.json"] },
    ]);

    expect(commands).toHaveLength(4);

    const vitestCmd = commands.find((c) => c.cwd === vitestDir);
    expect(vitestCmd).toEqual({
      command: "npx",
      args: ["vitest", "run", "--coverage"],
      cwd: vitestDir,
      ecosystem: "node-ts",
      label: "Vitest coverage (vitest-app)",
    });

    const jestCmd = commands.find((c) => c.cwd === jestDir);
    expect(jestCmd).toEqual({
      command: "npx",
      args: ["jest", "--coverage"],
      cwd: jestDir,
      ecosystem: "node-ts",
      label: "Jest coverage (jest-app)",
    });

    const c8Cmd = commands.find((c) => c.cwd === c8Dir);
    expect(c8Cmd).toEqual({
      command: "npx",
      args: ["c8", "--reporter=lcov", "--reporter=json", "npm", "test"],
      cwd: c8Dir,
      ecosystem: "node-ts",
      label: "c8 coverage (c8-app)",
    });

    const c8ScriptCmd = commands.find((c) => c.cwd === c8ScriptDir);
    expect(c8ScriptCmd).toEqual({
      command: "npx",
      args: ["c8", "--reporter=lcov", "node", "--test"],
      cwd: c8ScriptDir,
      ecosystem: "node-ts",
      label: "c8 coverage (c8-script-app)",
    });
  });

  it("detects dotnet test commands and prefers .sln over nested .csproj", () => {
    const slnDir = path.join(tempDir, "dotnet-api");
    const csprojDir = path.join(tempDir, "dotnet-api", "tests", "Api.Tests");
    mkdirSync(csprojDir, { recursive: true });

    const commands = detectRunnerCommands(tempDir, [
      {
        path: "dotnet-api/tests/Api.Tests",
        name: "Api.Tests",
        ecosystem: "dotnet",
        manifests: ["Api.Tests.csproj"],
      },
      {
        path: "dotnet-api",
        name: "DotNetApi",
        ecosystem: "dotnet",
        manifests: ["DotNetApi.sln"],
      },
    ]);

    expect(commands).toHaveLength(2);
    expect(commands[0]).toEqual({
      command: "dotnet",
      args: ["test", "DotNetApi.sln", "--collect:XPlat Code Coverage"],
      cwd: slnDir,
      ecosystem: "dotnet",
      label: "dotnet test coverage (DotNetApi)",
    });
    expect(commands[1]).toEqual({
      command: "dotnet",
      args: ["test", "Api.Tests.csproj", "--collect:XPlat Code Coverage"],
      cwd: csprojDir,
      ecosystem: "dotnet",
      label: "dotnet test coverage (Api.Tests)",
    });
  });

  it("detects both ecosystems in fixtures/polyglot-sample", () => {
    const detected = detectWorkspace(FIXTURE_DIR);
    const commands = detectRunnerCommands(detected.workspacePath, detected.projects);

    const dotnetSln = commands.find(
      (c) => c.ecosystem === "dotnet" && c.args.includes("DotNetApi.sln"),
    );
    const tsVitest = commands.find((c) => c.ecosystem === "node-ts" && c.args[0] === "vitest");

    expect(dotnetSln).toBeDefined();
    expect(tsVitest).toBeDefined();
    expect(dotnetSln?.args).toEqual(["test", "DotNetApi.sln", "--collect:XPlat Code Coverage"]);
    expect(tsVitest?.args).toEqual(["vitest", "run", "--coverage"]);
  });

  it("handles nested vitest configs, node --test, and excludes production .csproj while preferring test .csproj over test-less .sln", () => {
    const appDir = path.join(tempDir, "app");
    const appTestsDir = path.join(appDir, "tests");
    const nodeTestDir = path.join(tempDir, "native-node");
    const slnDir = path.join(tempDir, "services/api");
    const prodCsprojDir = path.join(slnDir, "src/Api");
    const testCsprojDir = path.join(tempDir, "tests/Api.Tests");

    for (const dir of [appTestsDir, nodeTestDir, prodCsprojDir, testCsprojDir]) {
      mkdirSync(dir, { recursive: true });
    }

    writeFileSync(
      path.join(appDir, "package.json"),
      JSON.stringify({ name: "app", devDependencies: { vitest: "^3.0.0" } }),
    );
    writeFileSync(path.join(appTestsDir, "vitest.config.ts"), "export default {};\n");
    writeFileSync(
      path.join(nodeTestDir, "package.json"),
      JSON.stringify({ name: "native-node", scripts: { test: "node --test" } }),
    );
    writeFileSync(path.join(slnDir, "Api.sln"), "");
    writeFileSync(
      path.join(prodCsprojDir, "Api.csproj"),
      '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    );
    writeFileSync(
      path.join(testCsprojDir, "Api.Tests.csproj"),
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup></Project>',
    );

    const commands = detectRunnerCommands(tempDir, [
      { path: "app", name: "app", ecosystem: "node-ts", manifests: ["package.json"] },
      {
        path: "native-node",
        name: "native-node",
        ecosystem: "node-ts",
        manifests: ["package.json"],
      },
      { path: "services/api", name: "Api", ecosystem: "dotnet", manifests: ["Api.sln"] },
      {
        path: "services/api/src/Api",
        name: "Api",
        ecosystem: "dotnet",
        manifests: ["Api.csproj"],
      },
      {
        path: "tests/Api.Tests",
        name: "Api.Tests",
        ecosystem: "dotnet",
        manifests: ["Api.Tests.csproj"],
      },
    ]);

    const appCmd = commands.find((c) => c.cwd === appDir);
    expect(appCmd?.args).toEqual([
      "vitest",
      "run",
      "--coverage",
      "--config",
      "tests/vitest.config.ts",
    ]);

    const nodeCmd = commands.find((c) => c.cwd === nodeTestDir);
    expect(nodeCmd).toEqual({
      command: "node",
      args: ["--test", "--experimental-test-coverage"],
      cwd: nodeTestDir,
      ecosystem: "node-ts",
      label: "Node test coverage (native-node)",
    });

    // Production .csproj must NOT emit a dotnet test command.
    expect(commands.some((c) => c.cwd === prodCsprojDir)).toBe(false);

    // Cross-directory test .csproj must precede the test-less .sln.
    const dotnetCmds = commands.filter((c) => c.ecosystem === "dotnet");
    expect(dotnetCmds.map((c) => c.args[1])).toEqual(["Api.Tests.csproj", "Api.sln"]);
  });
});

describe("parseCommandOverride", () => {
  it("parses safe quoted and escaped arguments without a shell", () => {
    expect(parseCommandOverride("node -e \"console.log('hi there')\"")).toEqual({
      command: "node",
      args: ["-e", "console.log('hi there')"],
    });
    expect(
      parseCommandOverride('dotnet test "My App.sln" --collect:"XPlat Code Coverage"'),
    ).toEqual({
      command: "dotnet",
      args: ["test", "My App.sln", "--collect:XPlat Code Coverage"],
    });
    expect(parseCommandOverride("npx vitest\\ run --coverage")).toEqual({
      command: "npx",
      args: ["vitest run", "--coverage"],
    });
  });

  it("rejects shell metacharacters, substitutions, control chars, and invalid quotes", () => {
    const badInputs = [
      "",
      "   ",
      "vitest; rm -rf /",
      "vitest && echo evil",
      "vitest | cat",
      "echo $(id)",
      "echo `id`",
      'echo "$(whoami)"',
      "echo hi > out.txt",
      "echo hi\necho bye",
      "echo hi\0bye",
      'echo "unterminated',
      "echo 'unterminated",
    ];
    for (const input of badInputs) {
      expect(
        () => parseCommandOverride(input),
        `expected error for: ${JSON.stringify(input)}`,
      ).toThrow(UnsafeCommandError);
    }
  });
});

describe("RunnerManager", () => {
  let tempDir: string;
  let manager: RunnerManager;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-runner-mgr-"));
    manager = new RunnerManager({ killGraceMs: 250, maxEventsPerRun: 50 });
  });

  afterEach(async () => {
    await manager.cancelAll();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("streams stdout and stderr lines live and spawns with shell: false", async () => {
    const sentinel = path.join(tempDir, "should-not-exist");
    const argWithShellChars = `hello; touch ${sentinel}`;
    const events: RunLogEvent[] = [];

    const started = manager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: [
        "-e",
        "console.log(process.argv[1]); console.error('warn-line'); process.stdout.write('trailing');",
        argWithShellChars,
      ],
    });

    const sub = manager.subscribe(started.runId, (ev) => events.push(ev));
    expect(sub).not.toBeNull();
    const finalSnapshot = await manager.waitForRun(started.runId);
    sub?.unsubscribe();

    expect(finalSnapshot.status).toBe("completed");
    expect(finalSnapshot.exitCode).toBe(0);
    expect(finalSnapshot.timedOut).toBe(false);
    expect(finalSnapshot.cancelled).toBe(false);

    const allEvents = manager.getEvents(started.runId);
    expect(allEvents.some((e) => e.type === "stdout" && e.line === argWithShellChars)).toBe(true);
    expect(allEvents.some((e) => e.type === "stdout" && e.line === "trailing")).toBe(true);
    expect(allEvents.some((e) => e.type === "stderr" && e.line === "warn-line")).toBe(true);
    expect(allEvents.at(-1)?.type).toBe("complete");
    expect(allEvents.at(-1)?.status).toBe("completed");
    // Proof that shell metacharacters were NOT interpreted.
    expect(() => readFileSync(sentinel)).toThrow();
  });

  it("enforces per-workspace concurrency lock across equivalent symlink paths", async () => {
    const linkDir = path.join(
      os.tmpdir(),
      `ata-runner-link-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    symlinkSync(tempDir, linkDir);

    try {
      const first = manager.startRun({
        workspacePath: tempDir,
        command: process.execPath,
        args: ["-e", "setTimeout(() => {}, 30000)"],
      });

      expect(() =>
        manager.startRun({
          workspacePath: linkDir,
          command: process.execPath,
          args: ["-e", "console.log('second')"],
        }),
      ).toThrow(RunAlreadyActiveError);

      await manager.cancelRun(first.runId);

      // Once cancelled, a new run for the same workspace succeeds.
      const second = manager.startRun({
        workspacePath: tempDir,
        command: process.execPath,
        args: ["-e", "console.log('ok')"],
      });
      const secondFinal = await manager.waitForRun(second.runId);
      expect(secondFinal.status).toBe("completed");
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
    }
  });

  it("enforces timeout and terminates runaway processes cleanly", async () => {
    const pidFile = path.join(tempDir, "timeout.pid");
    const started = manager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: [
        "-e",
        "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000);",
        pidFile,
      ],
      timeoutMs: 180,
    });

    const finalSnapshot = await manager.waitForRun(started.runId);
    expect(finalSnapshot.status).toBe("failed");
    expect(finalSnapshot.timedOut).toBe(true);
    expect(finalSnapshot.error).toMatch(/timed out/i);

    const events = manager.getEvents(started.runId);
    expect(events.at(-1)?.type).toBe("error");
    expect(events.at(-1)?.status).toBe("failed");

    const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    expect(Number.isFinite(pid)).toBe(true);
    expect(await waitForPidExit(pid)).toBe(true);
  });

  it("cancels mid-run via cancelRun and AbortSignal without leaving orphan processes", async () => {
    const pidFile = path.join(tempDir, "cancel.pid");
    const started = manager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: [
        "-e",
        "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); console.log('ready'); setTimeout(() => {}, 60000);",
        pidFile,
      ],
    });

    // Wait until the script has written its PID.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (manager.getEvents(started.runId).some((e) => e.line === "ready")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }

    const cancelled = await manager.cancelRun(started.runId);
    expect(cancelled).toBe(true);
    expect(await manager.cancelRun(started.runId)).toBe(false);

    const finalSnapshot = await manager.waitForRun(started.runId);
    expect(finalSnapshot.status).toBe("cancelled");
    expect(finalSnapshot.cancelled).toBe(true);

    const pid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
    expect(await waitForPidExit(pid)).toBe(true);

    // Also verify AbortSignal triggers cancellation.
    const controller = new AbortController();
    const abortRun = manager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: ["-e", "setTimeout(() => {}, 60000)"],
      signal: controller.signal,
    });
    controller.abort();
    const abortFinal = await manager.waitForRun(abortRun.runId);
    expect(abortFinal.status).toBe("cancelled");
    expect(abortFinal.cancelled).toBe(true);
  });

  it("retains bounded ring buffer of events and tracks droppedEvents", async () => {
    const tightManager = new RunnerManager({ maxEventsPerRun: 5 });
    const started = tightManager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: ["-e", "for (let i = 1; i <= 20; i++) console.log('line-' + i);"],
    });

    const finalSnapshot = await tightManager.waitForRun(started.runId);
    expect(finalSnapshot.status).toBe("completed");
    expect(finalSnapshot.eventCount).toBe(5);
    expect(finalSnapshot.droppedEvents).toBeGreaterThan(0);

    const events = tightManager.getEvents(started.runId);
    expect(events).toHaveLength(5);
    expect(events.at(-1)?.type).toBe("complete");
    expect(events.some((e) => e.line === "line-20")).toBe(true);
  });

  it("handles spawn ENOENT failures cleanly", async () => {
    const started = manager.startRun({
      workspacePath: tempDir,
      command: "definitely-nonexistent-ata-binary-xyz-999",
      args: [],
    });

    const finalSnapshot = await manager.waitForRun(started.runId);
    expect(finalSnapshot.status).toBe("failed");
    expect(finalSnapshot.error).toMatch(/spawn/i);
    expect(manager.getEvents(started.runId).at(-1)?.type).toBe("error");
  });

  it("awaits onRunCompleted hook before emitting the terminal complete event", async () => {
    const order: string[] = [];
    const started = manager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: ["-e", "console.log('done-work')"],
      onRunCompleted: async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        order.push("hook-finished");
      },
    });

    const sub = manager.subscribe(started.runId, (ev) => {
      if (ev.type === "complete") {
        order.push("sse-complete");
      }
    });
    expect(sub).not.toBeNull();
    const finalSnapshot = await manager.waitForRun(started.runId);
    sub?.unsubscribe();

    expect(finalSnapshot.status).toBe("completed");
    expect(order).toEqual(["hook-finished", "sse-complete"]);
  });

  it("logs a warning without failing exit-0 run when onRunCompleted throws", async () => {
    const started = manager.startRun({
      workspacePath: tempDir,
      command: process.execPath,
      args: ["-e", "console.log('ok')"],
      onRunCompleted: async () => {
        throw new Error("refresh boom");
      },
    });

    const finalSnapshot = await manager.waitForRun(started.runId);
    expect(finalSnapshot.status).toBe("completed");
    expect(
      manager
        .getEvents(started.runId)
        .some((e) => e.type === "stderr" && e.line?.includes("refresh boom")),
    ).toBe(true);
  });
});
