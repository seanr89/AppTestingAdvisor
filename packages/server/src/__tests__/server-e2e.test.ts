import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type DirectoryListing,
  type FileAnalysisRecord,
  type FileDetailResponse,
  type RecentWorkspace,
  WorkspaceAnalysisSchema,
} from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ServerInstance, startServer } from "../app.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

const NOISE_FILES = [
  "ts-app/src/types.d.ts",
  "ts-app/src/index.ts",
  "dotnet-api/src/DotNetApi/Migrations/Init.cs",
  "dotnet-api/src/DotNetApi/Sample.Designer.cs",
  "dotnet-api/src/DotNetApi/Models/OrderDto.cs",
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

  it("analyzes polyglot-sample with exact coverage metrics and 0 leaked noise files", async () => {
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

    // GET /api/workspace returns validated analysis.
    const workspaceRes = await fetch(`${instance.url}/api/workspace`);
    expect(workspaceRes.status).toBe(200);
    const cached = WorkspaceAnalysisSchema.parse(await workspaceRes.json());
    expect(cached.files).toHaveLength(10);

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
});
