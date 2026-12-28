import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceAnalysisSchema } from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../cli.js";
import { parseScanArgs, runScan } from "../scan.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

function createTempGitRepoWithUncoveredChange(rootDir: string): string {
  const repoDir = path.join(rootDir, "diff-repo");
  mkdirSync(path.join(repoDir, "src"), { recursive: true });
  mkdirSync(path.join(repoDir, "coverage"), { recursive: true });

  writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "diff-repo", type: "module" }),
  );
  const unchangedFile = path.join(repoDir, "src", "clean.ts");
  const changedFile = path.join(repoDir, "src", "feature.ts");

  writeFileSync(unchangedFile, "export function clean(x: number): number {\n  return x + 1;\n}\n");
  writeFileSync(
    changedFile,
    "export function feature(flag: boolean): number {\n  return flag ? 1 : 0;\n}\n",
  );

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: repoDir });

  // Modify feature.ts so it shows up in uncommitted git diff.
  writeFileSync(
    changedFile,
    [
      "export function feature(flag: boolean): number {",
      "  if (flag) {",
      "    return 42;",
      "  }",
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );

  const lcov = [
    "TN:",
    `SF:${unchangedFile}`,
    "DA:1,1",
    "DA:2,1",
    "LF:2",
    "LH:2",
    "BRF:0",
    "BRH:0",
    "end_of_record",
    "TN:",
    `SF:${changedFile}`,
    "DA:1,1",
    "DA:2,1",
    "DA:3,0",
    "DA:5,1",
    "LF:4",
    "LH:3",
    "BRDA:2,0,0,0",
    "BRDA:2,0,1,1",
    "BRF:2",
    "BRH:1",
    "end_of_record",
    "",
  ].join("\n");
  writeFileSync(path.join(repoDir, "coverage", "lcov.info"), lcov);

  return repoDir;
}

describe("ata scan CLI", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-scan-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("parses scan options and rejects invalid arguments", () => {
    const parsed = parseScanArgs([
      "./fixtures/polyglot-sample",
      "--diff",
      "--base",
      "main",
      "--report",
      "golden-reports/*",
      "-r",
      "coverage/lcov.info",
      "--format",
      "markdown",
      "--fail-on-high-risk",
    ]);

    expect(parsed).toEqual({
      workspacePath: path.resolve("./fixtures/polyglot-sample"),
      diff: true,
      baseBranch: "main",
      reportPaths: ["golden-reports/*", "coverage/lcov.info"],
      format: "markdown",
      failOnHighRisk: true,
      help: false,
    });

    expect(() => parseScanArgs(["--format", "html"])).toThrow(/Invalid --format/);
    expect(() => parseScanArgs(["a", "b"])).toThrow(/at most one/);
  });

  it("prints help text and exits 0", async () => {
    let output = "";
    const result = await runScan(["--help"], {
      stdout: (chunk) => {
        output += chunk;
      },
    });
    expect(result.exitCode).toBe(0);
    expect(output).toContain("ata scan [repo-path] [options]");
  });

  it("runs headlessly on polyglot-sample outputting valid JSON and exits 0 without --fail-on-high-risk", async () => {
    let stdout = "";
    const result = await runScan(
      [FIXTURE_DIR, "--report", "golden-reports/*", "--format", "json"],
      {
        stdout: (chunk) => {
          stdout += chunk;
        },
      },
    );

    expect(result.exitCode).toBe(0);
    const parsed = WorkspaceAnalysisSchema.parse(JSON.parse(stdout));
    expect(parsed.workspacePath).toBe(FIXTURE_DIR);
    expect(parsed.files).toHaveLength(10);
    expect(parsed.summary.excludedFiles).toBe(5);
  });

  it("runs headlessly on polyglot-sample outputting Markdown checklist and exits 1 with --fail-on-high-risk", async () => {
    let stdout = "";
    const cli = await runCli(
      [
        "scan",
        FIXTURE_DIR,
        "--report",
        "golden-reports/*",
        "--format",
        "markdown",
        "--fail-on-high-risk",
      ],
      {
        stdout: (chunk) => {
          stdout += chunk;
        },
        registerSignalHandlers: false,
      },
    );

    expect(cli.server).toBeUndefined();
    expect(cli.exitCode).toBe(1);
    expect(stdout).toContain("# TestBrief Review Checklist");
    expect(stdout).toContain("- [ ]");
    expect(stdout).toContain("ts-app/src/admin-route.ts");
    expect(stdout).toContain("dotnet-api/src/DotNetApi/OrdersController.cs");
    await cli.cleanup();
  });

  it("returns exit code 0 with --fail-on-high-risk when no high-risk findings exist", async () => {
    const cleanRepo = path.join(tempDir, "clean-repo");
    mkdirSync(path.join(cleanRepo, "src"), { recursive: true });
    mkdirSync(path.join(cleanRepo, "coverage"), { recursive: true });

    writeFileSync(
      path.join(cleanRepo, "package.json"),
      JSON.stringify({ name: "clean-repo", type: "module" }),
    );
    const srcFile = path.join(cleanRepo, "src", "math.ts");
    writeFileSync(
      srcFile,
      "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    );
    writeFileSync(
      path.join(cleanRepo, "coverage", "lcov.info"),
      [
        "TN:",
        `SF:${srcFile}`,
        "DA:1,1",
        "DA:2,1",
        "LF:2",
        "LH:2",
        "BRF:0",
        "BRH:0",
        "end_of_record",
        "",
      ].join("\n"),
    );

    let stdout = "";
    const result = await runScan(
      [cleanRepo, "--report", "coverage/lcov.info", "--format", "json", "--fail-on-high-risk"],
      {
        stdout: (chunk) => {
          stdout += chunk;
        },
      },
    );

    expect(result.exitCode).toBe(0);
    const parsed = WorkspaceAnalysisSchema.parse(JSON.parse(stdout));
    expect(parsed.files[0]?.riskScore).toBe(0);
    expect(parsed.files[0]?.advisories).toEqual([]);
  });

  it("supports --diff filtering on a git repository with uncommitted changes", async () => {
    const repoDir = createTempGitRepoWithUncoveredChange(tempDir);
    let stdout = "";

    const result = await runScan(
      [repoDir, "--diff", "--report", "coverage/lcov.info", "--format", "json"],
      {
        stdout: (chunk) => {
          stdout += chunk;
        },
      },
    );

    expect(result.exitCode).toBe(0);
    const parsed = WorkspaceAnalysisSchema.parse(JSON.parse(stdout));
    expect(parsed.isGitRepo).toBe(true);
    expect(parsed.files.map((f) => f.path)).toEqual(["src/feature.ts"]);
    expect(parsed.files[0]?.inCurrentDiff).toBe(true);
  });

  it("includes testingSetupGaps in JSON and Markdown output when testing setup is missing", async () => {
    const bareRepo = path.join(tempDir, "bare-repo");
    mkdirSync(path.join(bareRepo, "src"), { recursive: true });
    writeFileSync(
      path.join(bareRepo, "package.json"),
      JSON.stringify({
        name: "bare-repo",
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
      }),
    );
    writeFileSync(path.join(bareRepo, "src", "index.ts"), "export const answer = 42;\n");

    let jsonOut = "";
    const jsonResult = await runScan([bareRepo, "--format", "json"], {
      stdout: (chunk) => {
        jsonOut += chunk;
      },
    });
    expect(jsonResult.exitCode).toBe(0);
    const parsed = WorkspaceAnalysisSchema.parse(JSON.parse(jsonOut));
    expect(parsed.testingSetupGaps.some((g) => g.category === "placeholder-test-script")).toBe(
      true,
    );

    let mdOut = "";
    const mdResult = await runScan([bareRepo, "--format", "markdown"], {
      stdout: (chunk) => {
        mdOut += chunk;
      },
    });
    expect(mdResult.exitCode).toBe(0);
    expect(mdOut).toContain("## Testing Setup Gaps");
    expect(mdOut).toContain("Placeholder test script");
  });

  it("scans fixtures/dart-sample outputting clean JSON and Markdown", async () => {
    const dartFixture = path.resolve(import.meta.dirname, "../../../../fixtures/dart-sample");
    let jsonOut = "";
    const jsonResult = await runScan([dartFixture, "--format", "json"], {
      stdout: (chunk) => {
        jsonOut += chunk;
      },
    });
    expect(jsonResult.exitCode).toBe(0);
    const parsed = WorkspaceAnalysisSchema.parse(JSON.parse(jsonOut));
    expect(parsed.ecosystems).toEqual(["flutter-dart"]);
    expect(parsed.files.map((f) => f.path)).toEqual(["lib/billing_service.dart"]);

    let mdOut = "";
    const mdResult = await runScan([dartFixture, "--format", "markdown"], {
      stdout: (chunk) => {
        mdOut += chunk;
      },
    });
    expect(mdResult.exitCode).toBe(0);
    expect(mdOut).toContain("`Flutter/Dart`");
    expect(mdOut).toContain("lib/billing_service.dart");
  });
});
