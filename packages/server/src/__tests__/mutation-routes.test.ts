import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { STRYKER_NET_SETUP_HINT } from "@ata/adapter-dotnet";
import { STRYKER_JS_SETUP_HINT } from "@ata/adapter-node-ts";
import {
  type FileAnalysisRecord,
  type WorkspaceAnalysis,
  WorkspaceAnalysisSchema,
} from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ServerInstance, startServer } from "../app.js";
import {
  applySurvivingMutantsToFile,
  type MutationAuditCompletedResponse,
  type MutationAuditOptions,
  type MutationAuditUnavailableResponse,
} from "../mutation-routes.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");
const TS_ELIGIBILITY_PATH = "ts-app/src/eligibility.ts";
const DOTNET_ELIGIBILITY_PATH = "dotnet-api/src/DotNetApi/EligibilityService.cs";

function assertSortedByRiskDesc(files: readonly FileAnalysisRecord[]): void {
  for (let i = 1; i < files.length; i += 1) {
    const prev = files[i - 1];
    const curr = files[i];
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
}

async function selectFixtureWorkspace(instance: ServerInstance): Promise<WorkspaceAnalysis> {
  const res = await fetch(`${instance.url}/api/workspace/select`, {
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
  expect(res.status).toBe(200);
  return WorkspaceAnalysisSchema.parse(await res.json());
}

describe("POST /api/mutation-audit", () => {
  let tempDir: string;
  let storePath: string;
  let instance: ServerInstance | null = null;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-mutation-routes-"));
    storePath = path.join(tempDir, "workspaces.json");
  });

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = null;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function bootServer(mutationAudit?: MutationAuditOptions): Promise<ServerInstance> {
    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath,
      mutationAudit,
    });
    return instance;
  }

  it("enforces token and Origin protection, rejects traversal/bad input, and returns 404 for unknown files", async () => {
    const srv = await bootServer();

    // No active workspace selected -> 404
    const noWsRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(noWsRes.status).toBe(404);

    await selectFixtureWorkspace(srv);

    // Missing token -> 403
    const noTokenRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(noTokenRes.status).toBe(403);

    // Invalid token -> 403
    const badTokenRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": "invalid-token",
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(badTokenRes.status).toBe(403);

    // Cross-origin CSRF attempt -> 403
    const badOriginRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
        Origin: "https://attacker.example",
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(badOriginRes.status).toBe(403);

    // Path traversal -> 403
    const traversalRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: "../outside.ts" }),
    });
    expect(traversalRes.status).toBe(403);

    // Absolute path -> 403
    const absoluteRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: "/etc/passwd" }),
    });
    expect(absoluteRes.status).toBe(403);

    // Traversal in projectPath -> 403
    const projectTraversalRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({
        filePath: TS_ELIGIBILITY_PATH,
        projectPath: "../outside",
      }),
    });
    expect(projectTraversalRes.status).toBe(403);

    // Missing filePath -> 400
    const missingFieldRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({}),
    });
    expect(missingFieldRes.status).toBe(400);

    // Mismatched workspacePath -> 400
    const wrongWsRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({
        workspacePath: tempDir,
        filePath: TS_ELIGIBILITY_PATH,
      }),
    });
    expect(wrongWsRes.status).toBe(400);

    // Mismatched ecosystem -> 400
    const wrongEcoRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({
        filePath: TS_ELIGIBILITY_PATH,
        ecosystem: "dotnet",
      }),
    });
    expect(wrongEcoRes.status).toBe(400);

    // Unknown file -> 404
    const unknownFileRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: "ts-app/src/does-not-exist.ts" }),
    });
    expect(unknownFileRes.status).toBe(404);
  });

  it("returns graceful 200 unavailable responses with exact setup hints when StrykerJS or Stryker.NET is missing", async () => {
    const checkJs = vi.fn(async () => ({
      available: false,
      command: "npx",
      args: ["--no-install", "stryker"],
      setupHint: STRYKER_JS_SETUP_HINT,
    }));
    const checkNet = vi.fn(async () => ({
      available: false,
      command: "dotnet",
      args: ["stryker"],
      setupHint: STRYKER_NET_SETUP_HINT,
    }));

    const srv = await bootServer({
      checkStrykerJsAvailability: checkJs,
      checkStrykerNetAvailability: checkNet,
    });
    await selectFixtureWorkspace(srv);

    const tsRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(tsRes.status).toBe(200);
    const tsPayload = (await tsRes.json()) as MutationAuditUnavailableResponse;
    expect(tsPayload).toEqual({
      status: "unavailable",
      available: false,
      setupHint: STRYKER_JS_SETUP_HINT,
      filePath: TS_ELIGIBILITY_PATH,
      ecosystem: "node-ts",
    });
    expect(checkJs).toHaveBeenCalledTimes(1);

    const dotnetRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: DOTNET_ELIGIBILITY_PATH }),
    });
    expect(dotnetRes.status).toBe(200);
    const dotnetPayload = (await dotnetRes.json()) as MutationAuditUnavailableResponse;
    expect(dotnetPayload).toEqual({
      status: "unavailable",
      available: false,
      setupHint: STRYKER_NET_SETUP_HINT,
      filePath: DOTNET_ELIGIBILITY_PATH,
      ecosystem: "dotnet",
    });
    expect(checkNet).toHaveBeenCalledTimes(1);
  });

  it("returns graceful 200 unavailable when the runner itself detects missing Stryker", async () => {
    const srv = await bootServer({
      checkStrykerJsAvailability: async () => ({
        available: true,
        command: "npx",
        args: ["--no-install", "stryker"],
      }),
      runStrykerJsForFile: async () => ({
        mutants: [],
        survivingMutants: [],
        reportPath: path.join(tempDir, "mutation.json"),
        setupHint: STRYKER_JS_SETUP_HINT,
      }),
    });
    await selectFixtureWorkspace(srv);

    const res = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as MutationAuditUnavailableResponse;
    expect(payload.status).toBe("unavailable");
    expect(payload.available).toBe(false);
    expect(payload.setupHint).toBe(STRYKER_JS_SETUP_HINT);
  });

  it("merges mocked StrykerJS and Stryker.NET surviving mutants, elevates riskScore from 0 to > 0, adds high-severity advisories, and updates WorkspaceSummary", async () => {
    const tsReportPath = path.join(tempDir, "stryker-js-report.json");
    const tsSource = readFileSync(path.join(FIXTURE_DIR, TS_ELIGIBILITY_PATH), "utf8");
    const dotnetReportPath = path.join(tempDir, "stryker-net-report.json");
    const dotnetSource = readFileSync(path.join(FIXTURE_DIR, DOTNET_ELIGIBILITY_PATH), "utf8");

    const jsRunner = vi.fn(async (req: { command: string; args: string[]; cwd: string }) => {
      expect(req.command).toBe("npx");
      expect(req.args).toContain("--mutate");
      writeFileSync(
        tsReportPath,
        JSON.stringify({
          schemaVersion: "1.0",
          files: {
            [TS_ELIGIBILITY_PATH]: {
              language: "typescript",
              source: tsSource,
              mutants: [
                {
                  id: "ts-eq-1",
                  mutatorName: "EqualityOperator",
                  replacement: "age > 18",
                  location: {
                    start: { line: 7, column: 10 },
                    end: { line: 7, column: 19 },
                  },
                  status: "Survived",
                },
                {
                  id: "ts-bool-killed",
                  mutatorName: "BooleanLiteral",
                  replacement: "false",
                  location: {
                    start: { line: 7, column: 10 },
                    end: { line: 7, column: 19 },
                  },
                  status: "Killed",
                },
              ],
            },
          },
        }),
      );
      return { exitCode: 0, stdout: "ok", stderr: "" };
    });

    const netRunner = vi.fn(async (req: { command: string; args: string[]; cwd: string }) => {
      expect(req.command).toBe("dotnet");
      expect(req.args).toContain("stryker");
      writeFileSync(
        dotnetReportPath,
        JSON.stringify({
          schemaVersion: "1.0",
          files: {
            [DOTNET_ELIGIBILITY_PATH]: {
              language: "cs",
              source: dotnetSource,
              mutants: [
                {
                  id: "dotnet-eq-1",
                  mutatorName: "EqualityMutation",
                  replacement: "age > 18",
                  location: {
                    start: { line: 12, column: 16 },
                    end: { line: 12, column: 25 },
                  },
                  status: "Survived",
                },
                {
                  id: "dotnet-killed-1",
                  mutatorName: "EqualityMutation",
                  replacement: "age < 18",
                  location: {
                    start: { line: 12, column: 16 },
                    end: { line: 12, column: 25 },
                  },
                  status: "Killed",
                },
              ],
            },
          },
        }),
      );
      return { exitCode: 0, stdout: "ok", stderr: "" };
    });

    const srv = await bootServer({
      checkStrykerJsAvailability: async () => ({
        available: true,
        command: "npx",
        args: ["--no-install", "stryker"],
      }),
      checkStrykerNetAvailability: async () => ({
        available: true,
        command: "dotnet",
        args: ["stryker"],
        scope: "global",
      }),
      strykerJsOptions: {
        runner: jsRunner,
        reportPath: tsReportPath,
      },
      strykerNetOptions: {
        runner: netRunner,
        reportPath: dotnetReportPath,
      },
    });

    const initialAnalysis = await selectFixtureWorkspace(srv);
    const initialTs = initialAnalysis.files.find((f) => f.path === TS_ELIGIBILITY_PATH);
    const initialDotnet = initialAnalysis.files.find((f) => f.path === DOTNET_ELIGIBILITY_PATH);
    expect(initialTs?.riskScore).toBe(0);
    expect(initialTs?.survivingMutants).toEqual([]);
    expect(initialDotnet?.riskScore).toBe(0);
    expect(initialDotnet?.survivingMutants).toEqual([]);
    const initialMutantCount = initialAnalysis.summary.survivingMutantCount;
    const initialAdvisoryCount = initialAnalysis.summary.totalAdvisories;
    expect(initialMutantCount).toBe(0);

    // --- StrykerJS mutation audit on eligibility.ts ---
    const tsRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(tsRes.status).toBe(200);
    const tsPayload = (await tsRes.json()) as MutationAuditCompletedResponse;

    expect(tsPayload.status).toBe("completed");
    expect(tsPayload.available).toBe(true);
    expect(tsPayload.runId).toMatch(/^mut-/);
    expect(tsPayload.command).toContain("stryker run --mutate");
    expect(tsPayload.startedAt).toBeTruthy();
    expect(tsPayload.filePath).toBe(TS_ELIGIBILITY_PATH);
    expect(tsPayload.ecosystem).toBe("node-ts");
    expect(tsPayload.reportPath).toBe(tsReportPath);
    expect(tsPayload.mutantsCount).toBe(1);
    expect(tsPayload.survivingMutants).toHaveLength(1);
    expect(tsPayload.survivingMutants[0]?.id).toBe("ts-eq-1");
    expect(tsPayload.survivingMutants[0]?.status).toBe("Survived");
    expect(tsPayload.survivingMutants[0]?.symbolName).toBe("isEligible");

    expect(tsPayload.file.riskScore).toBeGreaterThan(0);
    const isEligibleSym = tsPayload.file.symbols.find((s) => s.name === "isEligible");
    expect(isEligibleSym?.riskScore).toBeGreaterThan(0);
    expect(isEligibleSym?.survivingMutants).toBe(1);
    expect(isEligibleSym?.riskBreakdown.survivingMutants).toBe(1);

    const tsAdv = tsPayload.file.advisories.find((a) => a.category === "surviving-mutant");
    expect(tsAdv).toBeDefined();
    expect(tsAdv?.severity).toBe("high");
    expect(tsAdv?.symbolName).toBe("isEligible");
    expect(tsAdv?.message).toContain("age >= 18");
    expect(tsAdv?.message).toContain("age > 18");
    expect(jsRunner).toHaveBeenCalledTimes(1);

    // --- Stryker.NET mutation audit on EligibilityService.cs ---
    const dotnetRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: DOTNET_ELIGIBILITY_PATH }),
    });
    expect(dotnetRes.status).toBe(200);
    const dotnetPayload = (await dotnetRes.json()) as MutationAuditCompletedResponse;

    expect(dotnetPayload.status).toBe("completed");
    expect(dotnetPayload.available).toBe(true);
    expect(dotnetPayload.filePath).toBe(DOTNET_ELIGIBILITY_PATH);
    expect(dotnetPayload.ecosystem).toBe("dotnet");
    expect(dotnetPayload.reportPath).toBe(dotnetReportPath);
    expect(dotnetPayload.mutantsCount).toBe(1);
    expect(dotnetPayload.survivingMutants[0]?.id).toBe("dotnet-eq-1");
    expect(dotnetPayload.survivingMutants[0]?.status).toBe("Survived");
    expect(dotnetPayload.survivingMutants[0]?.symbolName).toBe("EligibilityService.IsEligible");

    expect(dotnetPayload.file.riskScore).toBeGreaterThan(0);
    const isEligibleNetSym = dotnetPayload.file.symbols.find(
      (s) => s.name === "EligibilityService.IsEligible",
    );
    expect(isEligibleNetSym?.riskScore).toBeGreaterThan(0);
    expect(isEligibleNetSym?.survivingMutants).toBe(1);
    expect(isEligibleNetSym?.riskBreakdown.survivingMutants).toBe(1);

    const dotnetAdv = dotnetPayload.file.advisories.find((a) => a.category === "surviving-mutant");
    expect(dotnetAdv).toBeDefined();
    expect(dotnetAdv?.severity).toBe("high");
    expect(dotnetAdv?.symbolName).toBe("EligibilityService.IsEligible");
    expect(dotnetAdv?.message).toContain("age >= 18");
    expect(dotnetAdv?.message).toContain("age > 18");
    expect(netRunner).toHaveBeenCalledTimes(1);

    // --- Active workspace state persisted, summarized, and sorted by riskScore desc ---
    const updatedRes = await fetch(`${srv.url}/api/workspace`);
    expect(updatedRes.status).toBe(200);
    const updatedWorkspace = WorkspaceAnalysisSchema.parse(await updatedRes.json());

    expect(updatedWorkspace.summary.survivingMutantCount).toBe(initialMutantCount + 2);
    expect(updatedWorkspace.summary.totalAdvisories).toBe(initialAdvisoryCount + 2);
    assertSortedByRiskDesc(updatedWorkspace.files);

    const updatedTs = updatedWorkspace.files.find((f) => f.path === TS_ELIGIBILITY_PATH);
    const updatedDotnet = updatedWorkspace.files.find((f) => f.path === DOTNET_ELIGIBILITY_PATH);
    expect(updatedTs?.riskScore).toBeGreaterThan(0);
    expect(updatedDotnet?.riskScore).toBeGreaterThan(0);
  });

  it("scopes cwd and relativeFile when projectPath is supplied", async () => {
    const capturedCalls: Array<{ cwd: string; args: string[] }> = [];
    const tsReportPath = path.join(tempDir, "scoped-report.json");
    const runJs = vi.fn(async (cwd: string, relFile: string) => {
      capturedCalls.push({ cwd, args: [relFile] });
      return {
        mutants: [],
        survivingMutants: [],
        reportPath: tsReportPath,
      };
    });

    const srv = await bootServer({
      checkStrykerJsAvailability: async () => ({
        available: true,
        command: "npx",
        args: ["--no-install", "stryker"],
      }),
      runStrykerJsForFile: runJs,
    });
    await selectFixtureWorkspace(srv);

    const res = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({
        filePath: TS_ELIGIBILITY_PATH,
        projectPath: "ts-app",
      }),
    });
    expect(res.status).toBe(200);
    expect(capturedCalls).toEqual([
      {
        cwd: path.join(FIXTURE_DIR, "ts-app"),
        args: ["src/eligibility.ts"],
      },
    ]);

    // File outside projectPath -> 400
    const badScopeRes = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({
        filePath: DOTNET_ELIGIBILITY_PATH,
        projectPath: "ts-app",
      }),
    });
    expect(badScopeRes.status).toBe(400);
  });

  it("returns structured 504/500 failure responses when Stryker execution throws", async () => {
    const srv = await bootServer({
      checkStrykerJsAvailability: async () => ({
        available: true,
        command: "npx",
        args: ["--no-install", "stryker"],
      }),
      runStrykerJsForFile: async () => {
        throw new Error("StrykerJS mutation run timed out after 120000ms.");
      },
    });
    await selectFixtureWorkspace(srv);

    const res = await fetch(`${srv.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": srv.token,
      },
      body: JSON.stringify({ filePath: TS_ELIGIBILITY_PATH }),
    });
    expect(res.status).toBe(504);
    const payload = (await res.json()) as { status: string; error: string };
    expect(payload.status).toBe("failed");
    expect(payload.error).toContain("timed out");
  });

  it("preserves prior untested-error-path advisories when applying surviving mutants", () => {
    const baseFile: FileAnalysisRecord = {
      path: "ts-app/src/example.ts",
      ecosystem: "node-ts",
      commits90d: 1,
      inCurrentDiff: false,
      changedLinesInDiff: [],
      isCoverageStale: false,
      coveredLines: [1, 2, 3],
      uncoveredLines: [4],
      totalLines: 4,
      lineCoveragePct: 75,
      totalBranches: 2,
      coveredBranches: 2,
      branchCoveragePct: 100,
      branches: [],
      symbols: [
        {
          id: "sym-fn",
          name: "doWork",
          kind: "function",
          visibility: "public",
          isExported: true,
          isEndpoint: false,
          startLine: 1,
          endLine: 5,
          parameters: [],
          cyclomaticComplexity: 2,
          coveredLines: 3,
          uncoveredLines: 1,
          totalLines: 4,
          coveredBranches: 2,
          uncoveredBranches: 0,
          totalBranches: 2,
          survivingMutants: 0,
          riskScore: 1,
          riskBreakdown: {
            gapFactor: 0.5,
            complexityFactor: 1.585,
            churnWeight: 1.6931,
            visibilityWeight: 1.25,
          },
        },
      ],
      linkedTestFiles: [],
      survivingMutants: [],
      advisories: [
        {
          id: "adv-untested-error-path-existing",
          filePath: "ts-app/src/example.ts",
          symbolId: "sym-fn",
          symbolName: "doWork",
          category: "untested-error-path",
          severity: "high",
          title: "Untested catch block",
          message: "Line 4: `catch block` never executed.",
          remediationHint: "Add a test triggering the catch block.",
          startLine: 4,
          endLine: 4,
          linkedTestFiles: [],
          riskContribution: 1,
        },
      ],
      riskScore: 1,
      topAdvisoryCategory: "untested-error-path",
      excluded: false,
    };

    const updated = applySurvivingMutantsToFile(baseFile, [
      {
        id: "m-1",
        mutatorName: "EqualityOperator",
        status: "Survived",
        original: "x >= 0",
        replacement: "x > 0",
        startLine: 2,
        endLine: 2,
      },
    ]);

    expect(updated.survivingMutants).toHaveLength(1);
    expect(updated.survivingMutants[0]?.symbolId).toBe("sym-fn");
    expect(updated.advisories.some((a) => a.category === "untested-error-path")).toBe(true);
    expect(updated.advisories.some((a) => a.category === "surviving-mutant")).toBe(true);
    expect(updated.riskScore).toBeGreaterThan(baseFile.riskScore);
  });
});
