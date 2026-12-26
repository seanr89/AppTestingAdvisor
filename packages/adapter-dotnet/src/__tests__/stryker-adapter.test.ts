import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SurvivingMutantSchema } from "@ata/shared";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildStrykerNetCommand,
  checkStrykerNetAvailability,
  parseStrykerNetReport,
  runStrykerNetForFile,
  STRYKER_NET_SETUP_HINT,
  type StrykerNetJsonReport,
  type StrykerNetProcessRequest,
} from "../stryker-adapter.js";

const ELIGIBILITY_SOURCE = readFileSync(
  resolve(
    import.meta.dirname,
    "../../../../fixtures/polyglot-sample/dotnet-api/src/DotNetApi/EligibilityService.cs",
  ),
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

function buildEligibilityReport(
  fileKey = "dotnet-api\\src\\DotNetApi\\EligibilityService.cs",
): StrykerNetJsonReport {
  return {
    schemaVersion: "2",
    thresholds: { high: 80, low: 60 },
    projectRoot: "C:\\ci\\workspace",
    files: {
      [fileKey]: {
        language: "cs",
        source: ELIGIBILITY_SOURCE,
        mutants: [
          {
            id: "1",
            mutatorName: "Equality mutation",
            replacement: "age > 18",
            location: {
              start: { line: 12, column: 16 },
              end: { line: 12, column: 25 },
            },
            status: "Survived",
          },
          {
            id: "2",
            mutatorName: "Equality mutation",
            replacement: "age < 18",
            location: {
              start: { line: 12, column: 16 },
              end: { line: 12, column: 25 },
            },
            status: "Killed",
          },
          {
            id: "3",
            mutatorName: "Block removal mutation",
            replacement: "{}",
            description: "Removed method body",
            location: {
              start: { line: 11, column: 5 },
              end: { line: 13, column: 6 },
            },
            status: "NoCoverage",
          },
          {
            id: "4",
            mutatorName: "Logical mutation",
            replacement: "true",
            location: {
              start: { line: 12, column: 16 },
              end: { line: 12, column: 25 },
            },
            status: "Timeout",
          },
          {
            id: "5",
            mutatorName: "Statement mutation",
            replacement: "",
            location: {
              start: { line: 12, column: 9 },
              end: { line: 12, column: 26 },
            },
            status: "CompileError",
          },
          {
            id: "6",
            mutatorName: "String mutation",
            replacement: '""',
            location: {
              start: { line: 12, column: 16 },
              end: { line: 12, column: 25 },
            },
            status: "Ignored",
          },
        ],
      },
      "dotnet-api\\src\\DotNetApi\\OtherEligibilityService.cs": {
        language: "cs",
        source: "public class OtherEligibilityService {}\n",
        mutants: [
          {
            id: "99",
            mutatorName: "Equality mutation",
            replacement: "x > 0",
            location: {
              start: { line: 1, column: 1 },
              end: { line: 1, column: 5 },
            },
            status: "Survived",
          },
        ],
      },
    },
  };
}

describe("stryker-adapter (dotnet)", () => {
  it("parses Stryker.NET report, normalizes Windows paths, highlights boundary flips, and validates schema", () => {
    const report = buildEligibilityReport();

    const surviving = parseStrykerNetReport(JSON.stringify(report), {
      targetFile: "src/DotNetApi/EligibilityService.cs",
    });

    expect(surviving).toHaveLength(2);
    for (const mutant of surviving) {
      expect(() => SurvivingMutantSchema.parse(mutant)).not.toThrow();
    }

    expect(surviving[0]).toMatchObject({
      id: "1",
      mutatorName: "Equality mutation",
      status: "Survived",
      startLine: 12,
      startColumn: 16,
      endLine: 12,
      endColumn: 25,
      original: "age >= 18",
      replacement: "age > 18",
    });
    expect(surviving[0]?.description).toContain("age >= 18");
    expect(surviving[0]?.description).toContain("age > 18");

    expect(surviving[1]).toMatchObject({
      id: "3",
      mutatorName: "Block removal mutation",
      status: "NoCoverage",
      startLine: 11,
      endLine: 13,
      replacement: "{}",
      description: "Removed method body",
    });
    expect(surviving[1]?.original).toContain("return age >= 18;");

    const allMutants = parseStrykerNetReport(report, {
      targetFile: "src/DotNetApi/EligibilityService.cs",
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

  it("supports pathRebaser and throws on invalid JSON report shapes", () => {
    const report = buildEligibilityReport(
      "C:\\agent\\_work\\repo\\dotnet-api\\src\\DotNetApi\\EligibilityService.cs",
    );
    const mutants = parseStrykerNetReport(report, {
      targetFile: "dotnet-api/src/DotNetApi/EligibilityService.cs",
      pathRebaser: {
        rebase: (rawPath) => rawPath.replace(/\\/g, "/").replace(/^C:\/agent\/_work\/repo\//i, ""),
      },
    });
    expect(mutants).toHaveLength(2);
    expect(mutants[0]?.id).toBe("1");

    expect(() => parseStrykerNetReport('{"files": null}')).toThrow(
      /Invalid Stryker\.NET JSON report/,
    );
  });

  it("detects dotnet-stryker via local manifest, dotnet tool list, and handles missing tool/CLI", async () => {
    // 1. Local tool manifest `.config/dotnet-tools.json`.
    const manifestDir = createTempDir("ata-stryker-net-manifest-");
    mkdirSync(join(manifestDir, ".config"), { recursive: true });
    writeFileSync(
      join(manifestDir, ".config", "dotnet-tools.json"),
      JSON.stringify({
        version: 1,
        isRoot: true,
        tools: { "dotnet-stryker": { version: "4.4.0", commands: ["dotnet-stryker"] } },
      }),
      "utf8",
    );
    const fromManifest = await checkStrykerNetAvailability(manifestDir);
    expect(fromManifest).toEqual({
      available: true,
      command: "dotnet",
      args: ["stryker"],
      scope: "local",
    });

    // 2. Global install via `dotnet tool list --global`.
    const emptyDir = createTempDir("ata-stryker-net-empty-");
    const fromGlobal = await checkStrykerNetAvailability(emptyDir, {
      runner: async (req) => {
        if (req.args.includes("--global")) {
          return {
            exitCode: 0,
            stdout:
              "Package Id      Version      Commands\ndotnet-stryker  4.4.0  dotnet-stryker\n",
            stderr: "",
          };
        }
        return { exitCode: 0, stdout: "Package Id  Version  Commands\n", stderr: "" };
      },
    });
    expect(fromGlobal).toEqual({
      available: true,
      command: "dotnet",
      args: ["stryker"],
      scope: "global",
    });

    // 3. Not installed -> clear setupHint.
    const missing = await checkStrykerNetAvailability(emptyDir, {
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    expect(missing).toEqual({
      available: false,
      command: "dotnet",
      args: ["stryker"],
      setupHint: STRYKER_NET_SETUP_HINT,
    });
    expect(missing.setupHint).toContain("dotnet tool install -g dotnet-stryker");

    // 4. Missing `dotnet` binary (throws ENOENT) -> graceful unavailable result.
    const noCli = await checkStrykerNetAvailability(emptyDir, {
      runner: async () => {
        throw new Error("spawn dotnet ENOENT");
      },
    });
    expect(noCli.available).toBe(false);
    expect(noCli.setupHint).toBe(STRYKER_NET_SETUP_HINT);
  });

  it("builds shell-safe dotnet stryker commands and blocks traversal/flag injection", () => {
    const root = createTempDir("ata-stryker-net-cmd-");
    const cmd = buildStrykerNetCommand(root, "src\\DotNetApi\\EligibilityService.cs");
    expect(cmd).toEqual({
      command: "dotnet",
      args: ["stryker", "--mutate", "src/DotNetApi/EligibilityService.cs", "--reporter", "json"],
      cwd: root,
    });

    const withOpts = buildStrykerNetCommand(root, "src/DotNetApi/EligibilityService.cs", {
      configPath: "stryker-config.json",
      outputPath: "StrykerOutput/custom",
    });
    expect(withOpts.args).toEqual([
      "stryker",
      "--mutate",
      "src/DotNetApi/EligibilityService.cs",
      "--reporter",
      "json",
      "--config-file",
      "stryker-config.json",
      "--output",
      "StrykerOutput/custom",
    ]);

    expect(() => buildStrykerNetCommand(root, "../outside.cs")).toThrow(/escapes workspace root/);
    expect(() => buildStrykerNetCommand(root, "/abs/File.cs")).toThrow(/must be relative/);
    expect(() => buildStrykerNetCommand(root, "--mutate=all")).toThrow(/must not start with '-'/);
    expect(() => buildStrykerNetCommand(root, "File\0.cs")).toThrow(/null bytes/);
  });

  it("runs via injectable runner, picks latest timestamped StrykerOutput report, handles missing tool & cancellation", async () => {
    const root = createTempDir("ata-stryker-net-run-");

    // 1. Explicit availability check when skipAvailabilityCheck: false and tool absent.
    const unavailable = await runStrykerNetForFile(root, "src/DotNetApi/EligibilityService.cs", {
      skipAvailabilityCheck: false,
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    });
    expect(unavailable.survivingMutants).toEqual([]);
    expect(unavailable.setupHint).toBe(STRYKER_NET_SETUP_HINT);

    // 2. Successful mocked execution discovering newest timestamped StrykerOutput report.
    const oldDir = join(root, "StrykerOutput", "2026-01-01.00-00-00", "reports");
    const newDir = join(root, "StrykerOutput", "2026-12-26.10-30-00", "reports");
    const oldReport = join(oldDir, "mutation-report.json");
    const newReport = join(newDir, "mutation-report.json");
    const capturedRequests: StrykerNetProcessRequest[] = [];

    const result = await runStrykerNetForFile(root, "src/DotNetApi/EligibilityService.cs", {
      timeoutMs: 20_000,
      runner: async (req) => {
        capturedRequests.push(req);
        mkdirSync(oldDir, { recursive: true });
        mkdirSync(newDir, { recursive: true });
        writeFileSync(oldReport, JSON.stringify({ files: {} }), "utf8");
        writeFileSync(newReport, JSON.stringify(buildEligibilityReport()), "utf8");
        utimesSync(oldReport, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
        utimesSync(newReport, new Date(1_800_000_000_000), new Date(1_800_000_000_000));
        return { exitCode: 0, stdout: "Done", stderr: "" };
      },
    });

    expect(capturedRequests).toHaveLength(1);
    expect(capturedRequests[0]).toMatchObject({
      command: "dotnet",
      args: ["stryker", "--mutate", "src/DotNetApi/EligibilityService.cs", "--reporter", "json"],
      cwd: root,
      timeoutMs: 20_000,
    });
    expect(result.reportPath).toBe(newReport);
    expect(result.mutants).toHaveLength(6);
    expect(result.survivingMutants.map((m) => m.id)).toEqual(["1", "3"]);

    // 3. Cancellation via AbortSignal.
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      runStrykerNetForFile(root, "src/DotNetApi/EligibilityService.cs", {
        signal: preAborted.signal,
        runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    await expect(
      runStrykerNetForFile(root, "src/DotNetApi/EligibilityService.cs", {
        runner: async () => ({ exitCode: null, stdout: "", stderr: "", aborted: true }),
      }),
    ).rejects.toMatchObject({ name: "AbortError" });

    await expect(
      runStrykerNetForFile(root, "src/DotNetApi/EligibilityService.cs", {
        timeoutMs: 25,
        runner: async () => ({ exitCode: null, stdout: "", stderr: "", timedOut: true }),
      }),
    ).rejects.toThrow(/timed out after 25ms/);
  });
});
