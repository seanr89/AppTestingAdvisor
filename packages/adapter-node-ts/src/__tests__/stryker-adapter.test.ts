import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SurvivingMutantSchema } from "@ata/shared";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildStrykerJsCommand,
  checkStrykerJsAvailability,
  parseStrykerJsReport,
  runStrykerJsForFile,
  STRYKER_JS_SETUP_HINT,
  type StrykerJsonReport,
  type StrykerProcessRequest,
} from "../stryker-adapter.js";

const ELIGIBILITY_SOURCE = readFileSync(
  resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample/ts-app/src/eligibility.ts"),
  "utf8",
);

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function buildEligibilityReport(fileKey = "ts-app/src/eligibility.ts"): StrykerJsonReport {
  return {
    schemaVersion: "2",
    thresholds: { high: 80, low: 60 },
    projectRoot: "/ci/workspace",
    files: {
      [fileKey]: {
        language: "typescript",
        source: ELIGIBILITY_SOURCE,
        mutants: [
          {
            id: "mut-eq-1",
            mutatorName: "EqualityOperator",
            replacement: "age > 18",
            location: {
              start: { line: 7, column: 10 },
              end: { line: 7, column: 19 },
            },
            status: "Survived",
          },
          {
            id: "mut-eq-2",
            mutatorName: "EqualityOperator",
            replacement: "age < 18",
            location: {
              start: { line: 7, column: 10 },
              end: { line: 7, column: 19 },
            },
            status: "Killed",
          },
          {
            id: "mut-block-3",
            mutatorName: "BlockStatement",
            replacement: "{}",
            description: "Removed function body",
            location: {
              start: { line: 6, column: 50 },
              end: { line: 8, column: 2 },
            },
            status: "NoCoverage",
          },
          {
            id: "mut-timeout-4",
            mutatorName: "ConditionalExpression",
            replacement: "true",
            location: {
              start: { line: 7, column: 10 },
              end: { line: 7, column: 19 },
            },
            status: "Timeout",
          },
          {
            id: "mut-compile-5",
            mutatorName: "BooleanLiteral",
            replacement: "false",
            location: {
              start: { line: 7, column: 10 },
              end: { line: 7, column: 19 },
            },
            status: "CompileError",
          },
          {
            id: "mut-ignored-6",
            mutatorName: "StringLiteral",
            replacement: '""',
            location: {
              start: { line: 7, column: 10 },
              end: { line: 7, column: 19 },
            },
            status: "Ignored",
          },
          {
            id: "mut-unknown-7",
            mutatorName: "CustomMutator",
            replacement: "0",
            location: {
              start: { line: 7, column: 10 },
              end: { line: 7, column: 19 },
            },
            status: "TotallyUnknownStatus",
          },
        ],
      },
      "ts-app/src/my-eligibility.ts": {
        language: "typescript",
        source: "export const ok = true;\n",
        mutants: [
          {
            id: "mut-other-1",
            mutatorName: "BooleanLiteral",
            replacement: "false",
            location: {
              start: { line: 1, column: 19 },
              end: { line: 1, column: 23 },
            },
            status: "Survived",
          },
        ],
      },
    },
  };
}

describe("stryker-adapter (node-ts)", () => {
  it("parses StrykerJS report, extracts source slices, highlights boundary flips, and filters active mutants", () => {
    const report = buildEligibilityReport();

    const surviving = parseStrykerJsReport(JSON.stringify(report), {
      targetFile: "src/eligibility.ts",
    });

    expect(surviving).toHaveLength(2);
    for (const mutant of surviving) {
      expect(() => SurvivingMutantSchema.parse(mutant)).not.toThrow();
    }

    expect(surviving[0]).toMatchObject({
      id: "mut-eq-1",
      mutatorName: "EqualityOperator",
      status: "Survived",
      startLine: 7,
      startColumn: 10,
      endLine: 7,
      endColumn: 19,
      original: "age >= 18",
      replacement: "age > 18",
    });
    expect(surviving[0]?.description).toContain("age >= 18");
    expect(surviving[0]?.description).toContain("age > 18");

    expect(surviving[1]).toMatchObject({
      id: "mut-block-3",
      mutatorName: "BlockStatement",
      status: "NoCoverage",
      startLine: 6,
      endLine: 8,
      replacement: "{}",
      description: "Removed function body",
    });
    expect(surviving[1]?.original).toContain("return age >= 18;");

    const allMutants = parseStrykerJsReport(report, {
      targetFile: "src/eligibility.ts",
      includeAllStatuses: true,
    });
    expect(allMutants.map((m) => m.status)).toEqual([
      "Survived",
      "Killed",
      "NoCoverage",
      "Timeout",
      "CompileError",
      "Ignored",
    ]);
    for (const mutant of allMutants) {
      expect(() => SurvivingMutantSchema.parse(mutant)).not.toThrow();
    }
  });

  it("rebases container/CI report paths with pathRebaser and rejects invalid JSON payloads", () => {
    const report = buildEligibilityReport("/docker/app/ts-app/src/eligibility.ts");
    const mutants = parseStrykerJsReport(report, {
      targetFile: "ts-app/src/eligibility.ts",
      pathRebaser: {
        rebase: (rawPath) =>
          rawPath.startsWith("/docker/app/") ? rawPath.slice("/docker/app/".length) : rawPath,
      },
    });

    expect(mutants).toHaveLength(2);
    expect(mutants[0]?.id).toBe("mut-eq-1");

    expect(() => parseStrykerJsReport('{"schemaVersion":"2"}')).toThrow(
      /Invalid StrykerJS JSON report/,
    );
  });

  it("detects StrykerJS availability gracefully via local bin or package.json", async () => {
    const emptyDir = createTempDir("ata-stryker-js-empty-");
    const missing = await checkStrykerJsAvailability(emptyDir);
    expect(missing).toEqual({
      available: false,
      command: "npx",
      args: ["--no-install", "stryker"],
      setupHint: STRYKER_JS_SETUP_HINT,
    });
    expect(missing.setupHint).toContain("pnpm add -D @stryker-mutator/core");

    const pkgDir = createTempDir("ata-stryker-js-pkg-");
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ devDependencies: { "@stryker-mutator/core": "^8.7.0" } }),
      "utf8",
    );
    const fromPkg = await checkStrykerJsAvailability(pkgDir);
    expect(fromPkg.available).toBe(true);
    expect(fromPkg.setupHint).toBeUndefined();

    const binDir = createTempDir("ata-stryker-js-bin-");
    const dotBin = join(binDir, "node_modules", ".bin");
    mkdirSync(dotBin, { recursive: true });
    const binName = process.platform === "win32" ? "stryker.cmd" : "stryker";
    writeFileSync(join(dotBin, binName), "#!/bin/sh\n", "utf8");
    const fromBin = await checkStrykerJsAvailability(binDir);
    expect(fromBin.available).toBe(true);
    expect(fromBin.binPath).toContain(binName);
  });

  it("builds shell-safe npx commands and blocks traversal/flag injection", () => {
    const root = createTempDir("ata-stryker-js-cmd-");
    const cmd = buildStrykerJsCommand(root, "ts-app\\src\\eligibility.ts");
    expect(cmd).toEqual({
      command: "npx",
      args: ["--no-install", "stryker", "run", "--mutate", "ts-app/src/eligibility.ts"],
      cwd: root,
    });

    const withOptions = buildStrykerJsCommand(root, "src/eligibility.ts", {
      reporters: ["json", "clear-text"],
      configPath: "stryker.config.mjs",
    });
    expect(withOptions.args).toEqual([
      "--no-install",
      "stryker",
      "run",
      "--mutate",
      "src/eligibility.ts",
      "--reporters",
      "json,clear-text",
      "stryker.config.mjs",
    ]);

    expect(() => buildStrykerJsCommand(root, "../outside.ts")).toThrow(/escapes workspace root/);
    expect(() => buildStrykerJsCommand(root, "/abs/path.ts")).toThrow(/must be relative/);
    expect(() => buildStrykerJsCommand(root, "--exec=evil")).toThrow(/must not start with '-'/);
    expect(() => buildStrykerJsCommand(root, "src/bad\0.ts")).toThrow(/null bytes/);
    expect(() => buildStrykerJsCommand(root, "   ")).toThrow(/must not be empty/);
  });

  it("runs via injectable runner, handles missing Stryker gracefully, timeout, and AbortSignal cancellation", async () => {
    const root = createTempDir("ata-stryker-js-run-");
    const reportPath = join(root, "reports", "mutation", "mutation.json");

    // 1. Missing Stryker without runner returns setupHint cleanly instead of crashing.
    const unavailable = await runStrykerJsForFile(root, "ts-app/src/eligibility.ts");
    expect(unavailable.survivingMutants).toEqual([]);
    expect(unavailable.mutants).toEqual([]);
    expect(unavailable.setupHint).toBe(STRYKER_JS_SETUP_HINT);

    // 2. Successful mocked execution parses all mutants and survivingMutants.
    const capturedRequests: StrykerProcessRequest[] = [];
    const runResult = await runStrykerJsForFile(root, "ts-app/src/eligibility.ts", {
      timeoutMs: 15_000,
      runner: async (req) => {
        capturedRequests.push(req);
        mkdirSync(join(root, "reports", "mutation"), { recursive: true });
        writeFileSync(reportPath, JSON.stringify(buildEligibilityReport()), "utf8");
        return { exitCode: 0, stdout: "Mutation testing complete", stderr: "" };
      },
    });

    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]).toMatchObject({
      command: "npx",
      args: ["--no-install", "stryker", "run", "--mutate", "ts-app/src/eligibility.ts"],
      cwd: root,
      timeoutMs: 15_000,
    });
    expect(runResult.reportPath).toBe(reportPath);
    expect(runResult.mutants).toHaveLength(6);
    expect(runResult.survivingMutants.map((m) => m.id)).toEqual(["mut-eq-1", "mut-block-3"]);

    // 3. Pre-aborted AbortSignal throws AbortError without launching runner.
    const preAborted = new AbortController();
    preAborted.abort();
    let invoked = false;
    await expect(
      runStrykerJsForFile(root, "ts-app/src/eligibility.ts", {
        signal: preAborted.signal,
        runner: async () => {
          invoked = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(invoked).toBe(false);

    // 4. Runner reporting abort / timeout throws clear errors.
    await expect(
      runStrykerJsForFile(root, "ts-app/src/eligibility.ts", {
        runner: async () => ({ exitCode: null, stdout: "", stderr: "", aborted: true }),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    await expect(
      runStrykerJsForFile(root, "ts-app/src/eligibility.ts", {
        timeoutMs: 50,
        runner: async () => ({ exitCode: null, stdout: "", stderr: "", timedOut: true }),
      }),
    ).rejects.toThrow(/timed out after 50ms/);

    // 5. Missing report after non-zero exit throws descriptive error.
    await expect(
      runStrykerJsForFile(root, "ts-app/src/eligibility.ts", {
        reportPath: join(root, "missing.json"),
        runner: async () => ({ exitCode: 1, stdout: "", stderr: "config not found" }),
      }),
    ).rejects.toThrow(/exited with code 1.*config not found/);
  });
});
