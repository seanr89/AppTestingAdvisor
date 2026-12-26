import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type AdvisoryCategory,
  type ExportResponse,
  type FileDetailResponse,
  WorkspaceAnalysisSchema,
} from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ServerInstance, startServer } from "../app.js";
import type { MutationAuditCompletedResponse } from "../mutation-routes.js";

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures", "polyglot-sample");
const UI_DIST_DIR = path.join(REPO_ROOT, "packages", "ui", "dist");
const CLI_DIST_PATH = path.join(REPO_ROOT, "packages", "cli", "dist", "cli.js");
const EXPECTED_GAPS_PATH = path.join(FIXTURE_DIR, "EXPECTED_GAPS.json");

interface ExpectedGapEntry {
  id: string;
  ecosystem: "node-ts" | "dotnet";
  file: string;
  symbol: string;
  lineRange: { start: number; end: number };
  category: string;
  expectedInTopRisk: boolean;
}

interface ExpectedGapsManifest {
  reports: {
    nodeTs: {
      baselineMetrics: {
        linesCovered: number;
        linesValid: number;
        branchesCovered: number;
        branchesValid: number;
      };
    };
    dotnet: {
      baselineMetrics: {
        linesCovered: number;
        linesValid: number;
        branchesCovered: number;
        branchesValid: number;
      };
    };
  };
  gaps: ExpectedGapEntry[];
  fullyCoveredControls: Array<{
    ecosystem: "node-ts" | "dotnet";
    file: string;
    symbol: string;
    expectedSymbolRisk: number;
  }>;
  excludedNoiseFiles: Array<{
    ecosystem: "node-ts" | "dotnet";
    file: string;
    reason: string;
  }>;
}

function mapExpectedCategoryToAdvisory(expectedCategory: string): AdvisoryCategory {
  if (expectedCategory === "untested-branch") {
    return "partial-branch";
  }
  return expectedCategory as AdvisoryCategory;
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

function extractBuiltAssetUrls(html: string): { js: string[]; css: string[] } {
  const js: string[] = [];
  const css: string[] = [];

  for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/gi)) {
    if (match[1]) {
      js.push(match[1]);
    }
  }
  for (const match of html.matchAll(/<link[^>]+href="([^"]+\.css)"/gi)) {
    if (match[1]) {
      css.push(match[1]);
    }
  }
  return { js, css };
}

describe("M1-M3 end-to-end benchmark suite (compiled server + UI dist + CLI)", () => {
  const expected = JSON.parse(readFileSync(EXPECTED_GAPS_PATH, "utf8")) as ExpectedGapsManifest;
  let tempDir: string;
  let storePath: string;
  let instance: ServerInstance;
  let tsReportPath: string;

  beforeEach(async () => {
    expect(
      existsSync(path.join(UI_DIST_DIR, "index.html")),
      "packages/ui/dist/index.html is missing — run `pnpm build` before running e2e benchmarks.",
    ).toBe(true);
    expect(
      existsSync(CLI_DIST_PATH),
      "packages/cli/dist/cli.js is missing — run `pnpm build` before running e2e benchmarks.",
    ).toBe(true);

    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-e2e-bench-"));
    storePath = path.join(tempDir, "workspaces.json");
    tsReportPath = path.join(tempDir, "stryker-eligibility.json");

    const tsEligibilityRel = "ts-app/src/eligibility.ts";
    const tsEligibilitySource = readFileSync(path.join(FIXTURE_DIR, tsEligibilityRel), "utf8");

    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath,
      staticDir: UI_DIST_DIR,
      mutationAudit: {
        checkStrykerJsAvailability: async () => ({
          available: true,
          command: "npx",
          args: ["--no-install", "stryker"],
        }),
        strykerJsOptions: {
          reportPath: tsReportPath,
          runner: vi.fn(async () => {
            writeFileSync(
              tsReportPath,
              JSON.stringify({
                schemaVersion: "1.0",
                files: {
                  [tsEligibilityRel]: {
                    language: "typescript",
                    source: tsEligibilitySource,
                    mutants: [
                      {
                        id: "bench-eq-1",
                        mutatorName: "EqualityOperator",
                        replacement: "age > 18",
                        location: {
                          start: { line: 7, column: 10 },
                          end: { line: 7, column: 19 },
                        },
                        status: "Survived",
                      },
                    ],
                  },
                },
              }),
            );
            return { exitCode: 0, stdout: "Stryker benchmark complete", stderr: "" };
          }),
        },
      },
    });
  });

  afterEach(async () => {
    await instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("passes M1, M2, and M3 benchmark gates end-to-end", async () => {
    // --- M1 Gate: Built SPA static assets + session token injection ---
    const htmlRes = await fetch(instance.bootstrapUrl);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toContain("text/html");
    const html = await htmlRes.text();
    expect(html).toContain(`<meta name="ata-token" content="${instance.token}">`);

    const assets = extractBuiltAssetUrls(html);
    expect(assets.js.length).toBeGreaterThan(0);
    expect(assets.css.length).toBeGreaterThan(0);

    for (const jsPath of assets.js) {
      const assetRes = await fetch(`${instance.url}${jsPath}`);
      expect(assetRes.status, `JS asset ${jsPath}`).toBe(200);
      expect(assetRes.headers.get("content-type")).toContain("javascript");
      expect((await assetRes.text()).length).toBeGreaterThan(0);
    }
    for (const cssPath of assets.css) {
      const assetRes = await fetch(`${instance.url}${cssPath}`);
      expect(assetRes.status, `CSS asset ${cssPath}`).toBe(200);
      expect(assetRes.headers.get("content-type")).toContain("text/css");
      expect((await assetRes.text()).length).toBeGreaterThan(0);
    }

    // Select polyglot-sample workspace with committed golden reports
    const selectRes = await fetch(`${instance.url}/api/workspace/select`, {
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
    expect(selectRes.status).toBe(200);
    const analysis = WorkspaceAnalysisSchema.parse(await selectRes.json());

    // Exact 1:1 coverage parity against EXPECTED_GAPS.json
    const tsFiles = analysis.files.filter((f) => f.ecosystem === "node-ts");
    const dotnetFiles = analysis.files.filter((f) => f.ecosystem === "dotnet");

    const tsMetrics = expected.reports.nodeTs.baselineMetrics;
    expect(tsFiles.reduce((sum, f) => sum + f.coveredLines.length, 0)).toBe(tsMetrics.linesCovered);
    expect(tsFiles.reduce((sum, f) => sum + f.totalLines, 0)).toBe(tsMetrics.linesValid);
    expect(tsFiles.reduce((sum, f) => sum + f.coveredBranches, 0)).toBe(tsMetrics.branchesCovered);
    expect(tsFiles.reduce((sum, f) => sum + f.totalBranches, 0)).toBe(tsMetrics.branchesValid);

    // .NET golden Coverlet totals are 57/95 lines & 23/34 branches across 8 files.
    // Excluding the 3 noise files (Migrations/Init.cs 0/10, Models/OrderDto.cs 0/5,
    // Sample.Designer.cs 0/8 lines & 0/2 branches) leaves 57/72 lines & 23/32 branches.
    expect(dotnetFiles.reduce((sum, f) => sum + f.coveredLines.length, 0)).toBe(57);
    expect(dotnetFiles.reduce((sum, f) => sum + f.totalLines, 0)).toBe(72);
    expect(dotnetFiles.reduce((sum, f) => sum + f.coveredBranches, 0)).toBe(23);
    expect(dotnetFiles.reduce((sum, f) => sum + f.totalBranches, 0)).toBe(32);

    // /api/file?path=... returns source content + coverage cleanly
    const tsFileRes = await fetch(
      `${instance.url}/api/file?path=${encodeURIComponent("ts-app/src/discount-policy.ts")}`,
    );
    expect(tsFileRes.status).toBe(200);
    const tsDetail = (await tsFileRes.json()) as FileDetailResponse;
    expect(tsDetail.language).toBe("typescript");
    expect(tsDetail.content).toContain("calculateDiscount");
    expect(tsDetail.file.totalBranches).toBeGreaterThan(tsDetail.file.coveredBranches);

    const csFileRes = await fetch(
      `${instance.url}/api/file?path=${encodeURIComponent("dotnet-api/src/DotNetApi/OrderProcessor.cs")}`,
    );
    expect(csFileRes.status).toBe(200);
    const csDetail = (await csFileRes.json()) as FileDetailResponse;
    expect(csDetail.language).toBe("csharp");
    expect(csDetail.content).toContain("ProcessAsync");
    expect(csDetail.file.uncoveredLines.length).toBeGreaterThan(0);

    // --- M2 Gate: Deterministic blind spots, ranking, zero-risk controls & exclusions ---
    expect(analysis.summary.excludedFiles).toBe(expected.excludedNoiseFiles.length);
    expect(analysis.summary.excludedFiles).toBe(5);
    const filePaths = analysis.files.map((f) => f.path);
    for (const noise of expected.excludedNoiseFiles) {
      expect(filePaths).not.toContain(noise.file);
    }

    const fileByPath = new Map(analysis.files.map((f) => [f.path, f]));
    const deterministicGaps = expected.gaps.filter((g) => g.expectedInTopRisk);
    expect(deterministicGaps.length).toBeGreaterThan(0);

    for (const gap of deterministicGaps) {
      const record = fileByPath.get(gap.file);
      expect(record, `missing seeded gap file ${gap.file}`).toBeDefined();
      const expectedCategory = mapExpectedCategoryToAdvisory(gap.category);
      const matched = record?.advisories.find(
        (adv) =>
          adv.category === expectedCategory &&
          rangesOverlap(adv.startLine, adv.endLine, gap.lineRange.start, gap.lineRange.end),
      );
      expect(
        matched,
        `expected advisory (${expectedCategory}) overlapping L${gap.lineRange.start}-${gap.lineRange.end} in ${gap.file} for gap "${gap.id}"`,
      ).toBeDefined();
    }

    // All 3 gap files per ecosystem rank in the top 3 of their ecosystem
    const tsGapFiles = [
      ...new Set(deterministicGaps.filter((g) => g.ecosystem === "node-ts").map((g) => g.file)),
    ];
    const dotnetGapFiles = [
      ...new Set(deterministicGaps.filter((g) => g.ecosystem === "dotnet").map((g) => g.file)),
    ];
    expect(tsGapFiles).toHaveLength(3);
    expect(dotnetGapFiles).toHaveLength(3);

    const rankedTsTop3 = tsFiles.slice(0, 3).map((f) => f.path);
    const rankedDotNetTop3 = dotnetFiles.slice(0, 3).map((f) => f.path);
    for (const gapPath of tsGapFiles) {
      expect(rankedTsTop3).toContain(gapPath);
    }
    for (const gapPath of dotnetGapFiles) {
      expect(rankedDotNetTop3).toContain(gapPath);
    }

    // Controls (100%-covered complex + boundary controls) score strictly 0 with advisories: []
    const zeroRiskControlPaths = [
      ...expected.fullyCoveredControls.map((c) => c.file),
      ...expected.gaps.filter((g) => !g.expectedInTopRisk).map((g) => g.file),
    ];
    for (const controlPath of zeroRiskControlPaths) {
      const record = fileByPath.get(controlPath);
      expect(record, `missing control file ${controlPath}`).toBeDefined();
      expect(record?.riskScore).toBe(0);
      expect(record?.advisories).toEqual([]);
    }

    // All 6 gap files rank strictly above every 0-risk control
    const maxControlScore = Math.max(
      ...zeroRiskControlPaths.map((p) => fileByPath.get(p)?.riskScore ?? 0),
    );
    expect(maxControlScore).toBe(0);
    for (const gapPath of [...tsGapFiles, ...dotnetGapFiles]) {
      expect(fileByPath.get(gapPath)?.riskScore ?? 0).toBeGreaterThan(maxControlScore);
    }

    // --- M3 Gate: Exports, Targeted Agent Prompt, Mutation Audit & Headless CLI ---
    const mdExportRes = await fetch(`${instance.url}/api/export`, {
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
    expect(mdExportRes.status).toBe(200);
    const mdExport = (await mdExportRes.json()) as ExportResponse;
    expect(mdExport.format).toBe("markdown");
    expect(mdExport.content).toContain("# ");
    expect(mdExport.content).toContain("payment-client.ts");
    expect(mdExport.content).toContain("OrderProcessor.cs");

    const promptExportRes = await fetch(`${instance.url}/api/export`, {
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
    expect(promptExportRes.status).toBe(200);
    const promptExport = (await promptExportRes.json()) as ExportResponse;
    expect(promptExport.format).toBe("agent-prompt");
    expect(promptExport.content.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(promptExport.content, "utf8")).toBeLessThan(4096);
    expect(promptExport.content).toContain("discount-policy.ts");

    // Mocked single-file StrykerJS mutation audit elevates eligibility.ts from 0 -> > 0
    const beforeElig = fileByPath.get("ts-app/src/eligibility.ts");
    expect(beforeElig?.riskScore).toBe(0);

    const mutRes = await fetch(`${instance.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: FIXTURE_DIR,
        filePath: "ts-app/src/eligibility.ts",
        ecosystem: "node-ts",
      }),
    });
    expect(mutRes.status).toBe(200);
    const mutPayload = (await mutRes.json()) as MutationAuditCompletedResponse;
    expect(mutPayload.status).toBe("completed");
    expect(mutPayload.available).toBe(true);
    expect(mutPayload.file.riskScore).toBeGreaterThan(0);
    const mutantAdvisory = mutPayload.file.advisories.find(
      (a) => a.category === "surviving-mutant",
    );
    expect(mutantAdvisory).toBeDefined();
    expect(mutantAdvisory?.severity).toBe("high");
    expect(mutantAdvisory?.message).toContain("age >= 18");
    expect(mutantAdvisory?.message).toContain("age > 18");

    // Headless CLI: JSON format (exit 0)
    const jsonScan = await execFileAsync("node", [
      CLI_DIST_PATH,
      "scan",
      FIXTURE_DIR,
      "--report",
      "golden-reports/*",
      "--format",
      "json",
    ]);
    const scannedJson = WorkspaceAnalysisSchema.parse(JSON.parse(jsonScan.stdout));
    expect(scannedJson.files).toHaveLength(10);
    expect(scannedJson.summary.excludedFiles).toBe(5);

    // Headless CLI: Markdown format (exit 0)
    const mdScan = await execFileAsync("node", [
      CLI_DIST_PATH,
      "scan",
      FIXTURE_DIR,
      "--report",
      "golden-reports/*",
      "--format",
      "markdown",
    ]);
    expect(mdScan.stdout).toContain("# ");
    expect(mdScan.stdout).toContain("admin-route.ts");
    expect(mdScan.stdout).toContain("OrdersController.cs");

    // Headless CLI: --fail-on-high-risk exits with code 1
    let failExitCode: number | undefined;
    try {
      await execFileAsync("node", [
        CLI_DIST_PATH,
        "scan",
        FIXTURE_DIR,
        "--report",
        "golden-reports/*",
        "--format",
        "json",
        "--fail-on-high-risk",
      ]);
    } catch (error) {
      const err = error as { code?: number; stdout?: string };
      failExitCode = err.code;
      expect(WorkspaceAnalysisSchema.parse(JSON.parse(err.stdout ?? "{}")).files.length).toBe(10);
    }
    expect(failExitCode).toBe(1);
  }, 30_000);
});
