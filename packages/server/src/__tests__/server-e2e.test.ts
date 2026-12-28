import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { RoslynUnavailableError } from "@ata/adapter-dotnet";
import {
  type DirectoryListing,
  type FileAnalysisRecord,
  type FileDetailResponse,
  type RecentWorkspace,
  WorkspaceAnalysisSchema,
} from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeWorkspace } from "../analyzer.js";
import { type ServerInstance, startServer } from "../app.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

const NOISE_FILES = [
  "ts-app/src/types.d.ts",
  "ts-app/src/index.ts",
  "dotnet-api/src/DotNetApi/Migrations/Init.cs",
  "dotnet-api/src/DotNetApi/Sample.Designer.cs",
  "dotnet-api/src/DotNetApi/Models/OrderDto.cs",
];

const SEEDED_TS_GAPS = [
  "ts-app/src/admin-route.ts",
  "ts-app/src/payment-client.ts",
  "ts-app/src/discount-policy.ts",
];

const SEEDED_DOTNET_GAPS = [
  "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
  "dotnet-api/src/DotNetApi/OrdersController.cs",
  "dotnet-api/src/DotNetApi/OrderProcessor.cs",
];

const CONTROL_FILES = [
  "ts-app/src/pricing-engine.ts",
  "dotnet-api/src/DotNetApi/PricingEngine.cs",
  "ts-app/src/eligibility.ts",
  "dotnet-api/src/DotNetApi/EligibilityService.cs",
];

describe("@ata/server end-to-end API (polyglot-sample)", () => {
  let tempDir: string;
  let storePath: string;
  let instance: ServerInstance;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-e2e-"));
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

  it("analyzes polyglot-sample with M2 AST symbols, risk ranking, V1 advisories, and 0 leaked noise files", async () => {
    // Initially no workspace selected.
    const emptyRes = await fetch(`${instance.url}/api/workspace`);
    expect(emptyRes.status).toBe(404);

    // Health endpoint works before selection.
    const healthBefore = (await (await fetch(`${instance.url}/api/health`)).json()) as {
      ok: boolean;
      status: string;
      version: string;
      activeWorkspacePath?: string;
    };
    expect(healthBefore.ok).toBe(true);
    expect(healthBefore.status).toBe("ok");
    expect(healthBefore.activeWorkspacePath).toBeUndefined();

    // Select fixture workspace with golden-reports/*.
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

    expect(analysis.workspacePath).toBe(FIXTURE_DIR);
    expect(analysis.ecosystems).toEqual(["dotnet", "node-ts"]);

    // Verify zero noise files leaked.
    const filePaths = analysis.files.map((f) => f.path);
    for (const noise of NOISE_FILES) {
      expect(filePaths).not.toContain(noise);
    }

    // Verify exact per-ecosystem coverage totals matching EXPECTED_GAPS.json.
    const tsFiles = analysis.files.filter((f) => f.ecosystem === "node-ts");
    const dotnetFiles = analysis.files.filter((f) => f.ecosystem === "dotnet");

    expect(tsFiles).toHaveLength(5);
    expect(dotnetFiles).toHaveLength(5);

    const tsCoveredLines = tsFiles.reduce((sum, f) => sum + f.coveredLines.length, 0);
    const tsTotalLines = tsFiles.reduce((sum, f) => sum + f.totalLines, 0);
    const tsCoveredBranches = tsFiles.reduce((sum, f) => sum + f.coveredBranches, 0);
    const tsTotalBranches = tsFiles.reduce((sum, f) => sum + f.totalBranches, 0);
    expect(tsCoveredLines).toBe(32);
    expect(tsTotalLines).toBe(47);
    expect(tsCoveredBranches).toBe(17);
    expect(tsTotalBranches).toBe(31);

    const dotnetCoveredLines = dotnetFiles.reduce((sum, f) => sum + f.coveredLines.length, 0);
    const dotnetTotalLines = dotnetFiles.reduce((sum, f) => sum + f.totalLines, 0);
    const dotnetCoveredBranches = dotnetFiles.reduce((sum, f) => sum + f.coveredBranches, 0);
    const dotnetTotalBranches = dotnetFiles.reduce((sum, f) => sum + f.totalBranches, 0);
    // Raw golden Coverlet totals are 57/95 lines and 23/34 branches across 8 files.
    // Excluding the 3 noise files (Migrations/Init.cs 0/10, Models/OrderDto.cs 0/5,
    // Sample.Designer.cs 0/8 lines & 0/2 branches) yields 57/72 lines and 23/32 branches.
    expect(dotnetCoveredLines).toBe(57);
    expect(dotnetTotalLines).toBe(72);
    expect(dotnetCoveredBranches).toBe(23);
    expect(dotnetTotalBranches).toBe(32);
    expect(analysis.summary.excludedFiles).toBe(5);

    // Health endpoint now reflects active workspace.
    const healthAfter = (await (await fetch(`${instance.url}/api/health`)).json()) as {
      ok: boolean;
      status: string;
      workspacePath?: string;
      activeWorkspacePath?: string;
    };
    expect(healthAfter.workspacePath).toBe(FIXTURE_DIR);
    expect(healthAfter.activeWorkspacePath).toBe(FIXTURE_DIR);

    // GET /api/workspace returns validated M2 analysis sorted by riskScore desc (path asc tie-break).
    const workspaceRes = await fetch(`${instance.url}/api/workspace`);
    expect(workspaceRes.status).toBe(200);
    const cached = WorkspaceAnalysisSchema.parse(await workspaceRes.json());
    expect(cached.files).toHaveLength(10);
    expect(cached.warnings).toEqual([]);

    for (let i = 1; i < cached.files.length; i += 1) {
      const prev = cached.files[i - 1];
      const curr = cached.files[i];
      expect(prev).toBeDefined();
      expect(curr).toBeDefined();
      if (prev && curr) {
        if (prev.riskScore === curr.riskScore) {
          expect(prev.path.localeCompare(curr.path)).toBeLessThanOrEqual(0);
        } else {
          expect(prev.riskScore).toBeGreaterThan(curr.riskScore);
        }
      }
    }

    const fileByPath = new Map(cached.files.map((f) => [f.path, f]));

    // Every file carries real AST symbols with structured riskBreakdown payloads.
    for (const file of cached.files) {
      expect(file.symbols.length).toBeGreaterThan(0);
      for (const sym of file.symbols) {
        expect(sym.riskBreakdown).toBeDefined();
        expect(sym.riskBreakdown.complexityFactor).toBeGreaterThan(0);
        expect(sym.riskBreakdown.churnWeight).toBeGreaterThanOrEqual(1);
        expect(sym.riskBreakdown.visibilityWeight).toBeGreaterThanOrEqual(1);
      }
    }

    // All 6 seeded gap files carry positive risk and advisories, and rank top 3 per ecosystem.
    const rankedTsPaths = cached.files.filter((f) => f.ecosystem === "node-ts").map((f) => f.path);
    const rankedDotNetPaths = cached.files
      .filter((f) => f.ecosystem === "dotnet")
      .map((f) => f.path);

    for (const gapPath of SEEDED_TS_GAPS) {
      const record = fileByPath.get(gapPath);
      expect(record, `missing ${gapPath}`).toBeDefined();
      expect(record?.riskScore).toBeGreaterThan(0);
      expect(record?.advisories.length).toBeGreaterThan(0);
      expect(rankedTsPaths.slice(0, 3)).toContain(gapPath);
    }

    for (const gapPath of SEEDED_DOTNET_GAPS) {
      const record = fileByPath.get(gapPath);
      expect(record, `missing ${gapPath}`).toBeDefined();
      expect(record?.riskScore).toBeGreaterThan(0);
      expect(record?.advisories.length).toBeGreaterThan(0);
      expect(rankedDotNetPaths.slice(0, 3)).toContain(gapPath);
    }

    // Spot-check specific V1 advisory categories & linked test files.
    expect(
      fileByPath.get("ts-app/src/admin-route.ts")?.advisories.map((a) => a.category),
    ).toContain("zero-coverage-export");
    expect(
      fileByPath.get("ts-app/src/payment-client.ts")?.advisories.map((a) => a.category),
    ).toEqual(["untested-error-path", "untested-error-path"]);
    expect(
      fileByPath.get("ts-app/src/discount-policy.ts")?.advisories.map((a) => a.category),
    ).toEqual(["partial-branch", "partial-branch"]);
    expect(fileByPath.get("ts-app/src/discount-policy.ts")?.linkedTestFiles).toContain(
      "ts-app/tests/discount-policy.test.ts",
    );
    expect(
      fileByPath
        .get("dotnet-api/src/DotNetApi/OrdersController.cs")
        ?.advisories.map((a) => a.category),
    ).toContain("zero-coverage-export");
    expect(
      fileByPath
        .get("dotnet-api/src/DotNetApi/OrderProcessor.cs")
        ?.advisories.map((a) => a.category),
    ).toContain("untested-error-path");
    expect(fileByPath.get("dotnet-api/src/DotNetApi/OrderProcessor.cs")?.linkedTestFiles).toContain(
      "dotnet-api/tests/DotNetApi.Tests/OrderProcessorTests.cs",
    );
    expect(
      fileByPath
        .get("dotnet-api/src/DotNetApi/DiscountCalculator.cs")
        ?.advisories.map((a) => a.category),
    ).toEqual(["partial-branch", "partial-branch"]);

    // 100%-covered complex & boundary controls score strictly 0 with zero advisories.
    for (const controlPath of CONTROL_FILES) {
      const record = fileByPath.get(controlPath);
      expect(record, `missing control ${controlPath}`).toBeDefined();
      expect(record?.riskScore).toBe(0);
      expect(record?.advisories).toEqual([]);
      expect(record?.symbols.every((s) => s.riskScore === 0)).toBe(true);
    }

    // Verify summary KPI counts reflect M2 advisories and risk scores.
    expect(cached.summary.highRiskSymbolCount).toBe(4);
    expect(cached.summary.untestedErrorPathCount).toBe(3);
    expect(cached.summary.zeroCoverageExportCount).toBe(2);
    expect(cached.summary.totalAdvisories).toBe(9);
    expect(cached.summary.excludedFiles).toBe(5);

    // Recent workspaces persisted in temp store.
    const recentRes = await fetch(`${instance.url}/api/workspaces/recent`);
    expect(recentRes.status).toBe(200);
    const recent = (await recentRes.json()) as RecentWorkspace[];
    expect(recent).toHaveLength(1);
    expect(recent[0]?.path).toBe(FIXTURE_DIR);
    expect(recent[0]?.ecosystems).toEqual(["dotnet", "node-ts"]);

    // Directory listing works and detects ecosystems.
    const dirRes = await fetch(
      `${instance.url}/api/fs/directories?path=${encodeURIComponent(FIXTURE_DIR)}`,
    );
    expect(dirRes.status).toBe(200);
    const listing = (await dirRes.json()) as DirectoryListing;
    expect(listing.currentPath).toBe(FIXTURE_DIR);
    const tsAppEntry = listing.entries.find((e) => e.name === "ts-app");
    expect(tsAppEntry?.detectedEcosystems).toContain("node-ts");

    // GET /api/files supports filtering and sorting.
    const filesRes = await fetch(`${instance.url}/api/files?ecosystem=dotnet&sort=path&order=asc`);
    expect(filesRes.status).toBe(200);
    const filteredFiles = (await filesRes.json()) as FileAnalysisRecord[];
    expect(filteredFiles).toHaveLength(5);
    expect(filteredFiles.every((f) => f.ecosystem === "dotnet")).toBe(true);

    // Both GET /api/file?path=... and GET /api/files/:encodedPath return FileDetailResponse.
    const targetTs = "ts-app/src/discount-policy.ts";
    const detailByQueryRes = await fetch(
      `${instance.url}/api/file?path=${encodeURIComponent(targetTs)}`,
    );
    expect(detailByQueryRes.status).toBe(200);
    const detailByQuery = (await detailByQueryRes.json()) as FileDetailResponse;
    expect(detailByQuery.file.path).toBe(targetTs);
    expect(detailByQuery.language).toBe("typescript");
    expect(detailByQuery.content).toContain("calculateDiscount");

    const targetCs = "dotnet-api/src/DotNetApi/OrderProcessor.cs";
    const detailByParamRes = await fetch(
      `${instance.url}/api/files/${encodeURIComponent(targetCs)}`,
    );
    expect(detailByParamRes.status).toBe(200);
    const detailByParam = (await detailByParamRes.json()) as FileDetailResponse;
    expect(detailByParam.file.path).toBe(targetCs);
    expect(detailByParam.language).toBe("csharp");
    expect(detailByParam.content).toContain("ProcessAsync");
  });

  it("gracefully falls back to coverage-only .NET records when Roslyn runner is unavailable", async () => {
    const analysis = await analyzeWorkspace(FIXTURE_DIR, {
      reportPaths: ["golden-reports/*"],
      roslynOptions: {
        runner: async () => {
          throw new RoslynUnavailableError("mocked: DotNetAstAnalyzer.dll unavailable");
        },
      },
    });

    const validated = WorkspaceAnalysisSchema.parse(analysis);
    expect(validated.files).toHaveLength(10);
    expect(validated.summary.excludedFiles).toBe(5);
    expect(validated.warnings.some((w) => w.includes("Roslyn C# AST analysis unavailable"))).toBe(
      true,
    );

    // .NET files keep exact coverage totals without crashing, with empty AST symbols.
    const dotnetFiles = validated.files.filter((f) => f.ecosystem === "dotnet");
    expect(dotnetFiles).toHaveLength(5);
    expect(dotnetFiles.reduce((sum, f) => sum + f.coveredLines.length, 0)).toBe(57);
    expect(dotnetFiles.reduce((sum, f) => sum + f.totalLines, 0)).toBe(72);
    expect(dotnetFiles.reduce((sum, f) => sum + f.coveredBranches, 0)).toBe(23);
    expect(dotnetFiles.reduce((sum, f) => sum + f.totalBranches, 0)).toBe(32);
    for (const file of dotnetFiles) {
      expect(file.symbols).toEqual([]);
      expect(file.riskScore).toBe(0);
    }

    // Node/TS files still get full AST symbols, risk scores, and advisories.
    const tsFiles = validated.files.filter((f) => f.ecosystem === "node-ts");
    expect(tsFiles).toHaveLength(5);
    expect(tsFiles.find((f) => f.path === "ts-app/src/admin-route.ts")?.riskScore).toBeGreaterThan(
      0,
    );
    expect(
      tsFiles.find((f) => f.path === "ts-app/src/payment-client.ts")?.advisories.length,
    ).toBeGreaterThan(0);
  });

  it("gracefully falls back to coverage-only .NET records when Roslyn runner throws unexpectedly", async () => {
    const analysis = await analyzeWorkspace(FIXTURE_DIR, {
      reportPaths: ["golden-reports/*"],
      roslynOptions: {
        runner: async () => {
          throw new Error("simulated Roslyn crash");
        },
      },
    });

    const validated = WorkspaceAnalysisSchema.parse(analysis);
    expect(validated.files).toHaveLength(10);
    expect(validated.warnings.some((w) => w.includes("Roslyn C# AST analysis failed"))).toBe(true);
    const dotnetFiles = validated.files.filter((f) => f.ecosystem === "dotnet");
    expect(dotnetFiles).toHaveLength(5);
    expect(dotnetFiles.every((f) => f.symbols.length === 0 && f.riskScore === 0)).toBe(true);
  });

  it("removes recent workspaces via query param or JSON body and persists across restarts", async () => {
    const repoA = path.join(tempDir, "repo-alpha");
    const repoB = path.join(tempDir, "repo-beta");
    instance.store.record({
      path: repoA,
      name: "repo-alpha",
      ecosystems: ["node-ts"],
      lastOpenedAt: "2026-12-28T10:00:00.000Z",
    });
    instance.store.record({
      path: repoB,
      name: "repo-beta",
      ecosystems: ["dotnet"],
      lastOpenedAt: "2026-12-28T11:00:00.000Z",
    });

    // Missing path returns 400.
    const missingRes = await fetch(`${instance.url}/api/workspaces/recent`, {
      method: "DELETE",
      headers: { "X-ATA-Token": instance.token },
    });
    expect(missingRes.status).toBe(400);

    // Delete repoA via ?path= query param.
    const deleteByQuery = await fetch(
      `${instance.url}/api/workspaces/recent?path=${encodeURIComponent(repoA)}`,
      {
        method: "DELETE",
        headers: { "X-ATA-Token": instance.token },
      },
    );
    expect(deleteByQuery.status).toBe(200);
    const afterQuery = (await deleteByQuery.json()) as RecentWorkspace[];
    expect(afterQuery.map((w) => w.path)).toEqual([repoB]);

    // Restart server pointing at the same storePath to verify persistence.
    await instance.close();
    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath,
    });
    const afterRestartRes = await fetch(`${instance.url}/api/workspaces/recent`);
    expect(afterRestartRes.status).toBe(200);
    const afterRestart = (await afterRestartRes.json()) as RecentWorkspace[];
    expect(afterRestart.map((w) => w.path)).toEqual([repoB]);

    // Delete repoB via JSON body.
    const deleteByBody = await fetch(`${instance.url}/api/workspaces/recent`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({ path: repoB }),
    });
    expect(deleteByBody.status).toBe(200);
    const afterBody = (await deleteByBody.json()) as RecentWorkspace[];
    expect(afterBody).toEqual([]);
  });
});
