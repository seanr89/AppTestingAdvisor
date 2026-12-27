import type { FileAnalysisRecord, WorkspaceAnalysis } from "@ata/shared";
import { describe, expect, it } from "vitest";
import {
  buildLineCoverageMap,
  computeGapTargets,
  computeHighRiskKpi,
  formatBranchMissedSummary,
} from "./coverage";

function makeFile(overrides: Partial<FileAnalysisRecord> = {}): FileAnalysisRecord {
  return {
    path: "src/service.ts",
    ecosystem: "node-ts",
    commits90d: 4,
    inCurrentDiff: false,
    changedLinesInDiff: [],
    isCoverageStale: false,
    coveredLines: [1, 2, 5],
    uncoveredLines: [3, 4],
    lineHits: { "1": 3, "2": 3, "3": 0, "4": 0, "5": 1 },
    totalLines: 5,
    lineCoveragePct: 60,
    totalBranches: 2,
    coveredBranches: 1,
    branchCoveragePct: 50,
    branches: [
      {
        id: "b1",
        line: 2,
        kind: "if",
        hits: [3, 0],
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
      },
    ],
    symbols: [],
    linkedTestFiles: ["src/service.test.ts"],
    survivingMutants: [],
    advisories: [],
    riskScore: 0,
    excluded: false,
    ...overrides,
  };
}

describe("formatBranchMissedSummary", () => {
  it("prefers explicit missedDescription when present", () => {
    expect(
      formatBranchMissedSummary({
        id: "b1",
        line: 10,
        kind: "ternary",
        hits: [1, 0],
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
        missedDescription: "fallback arm never taken",
      }),
    ).toBe("fallback arm never taken");
  });

  it("explains false/else and true/if missed paths for 2-arm branches", () => {
    expect(
      formatBranchMissedSummary({
        id: "b1",
        line: 10,
        kind: "if",
        hits: [4, 0],
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
      }),
    ).toBe("1/2 paths executed (false/else path missed)");

    expect(
      formatBranchMissedSummary({
        id: "b2",
        line: 12,
        kind: "if",
        hits: [0, 2],
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
      }),
    ).toBe("1/2 paths executed (true/if path missed)");
  });
});

describe("buildLineCoverageMap & computeGapTargets", () => {
  it("prioritizes partial-branch status and groups contiguous uncovered lines into one gap target", () => {
    const file = makeFile({
      changedLinesInDiff: [2, 3],
    });
    const map = buildLineCoverageMap(file, 6);

    expect(map.get(1)?.status).toBe("covered");
    expect(map.get(1)?.hitCount).toBe(3);
    expect(map.get(2)?.status).toBe("partial-branch");
    expect(map.get(2)?.inCurrentDiff).toBe(true);
    expect(map.get(3)?.status).toBe("uncovered");
    expect(map.get(4)?.status).toBe("uncovered");
    expect(map.get(5)?.status).toBe("covered");
    expect(map.get(6)?.status).toBe("neutral");

    const targets = computeGapTargets(map, 6);
    expect(targets).toEqual([
      {
        lineNumber: 2,
        endLineNumber: 2,
        kind: "partial-branch",
        label: "1/2 paths executed (false/else path missed)",
      },
      {
        lineNumber: 3,
        endLineNumber: 4,
        kind: "uncovered-block",
        label: "Uncovered lines 3–4 (2)",
      },
    ]);
  });
});

describe("computeHighRiskKpi", () => {
  it("uses summary.highRiskSymbolCount when symbols are scored", () => {
    const analysis = {
      schemaVersion: "1.0.0",
      workspacePath: "/repo",
      workspaceName: "repo",
      analyzedAt: "2026-12-26T00:00:00.000Z",
      isGitRepo: true,
      ecosystems: ["node-ts"],
      reports: [],
      summary: {
        totalFiles: 1,
        excludedFiles: 0,
        staleFileCount: 0,
        diffFileCount: 0,
        totalLines: 5,
        coveredLines: 3,
        lineCoveragePct: 60,
        totalBranches: 2,
        coveredBranches: 1,
        branchCoveragePct: 50,
        highRiskSymbolCount: 3,
        untestedErrorPathCount: 0,
        zeroCoverageExportCount: 0,
        survivingMutantCount: 0,
        totalAdvisories: 0,
        ecosystems: ["node-ts"],
      },
      files: [makeFile()],
      warnings: [],
      testingSetupGaps: [],
    } satisfies WorkspaceAnalysis;

    expect(computeHighRiskKpi(analysis)).toEqual({
      count: 3,
      unitLabel: "symbols scored ≥ 10",
    });
  });

  it("falls back to high-gap files during Phase 1 before AST symbols exist", () => {
    const analysis = {
      schemaVersion: "1.0.0",
      workspacePath: "/repo",
      workspaceName: "repo",
      analyzedAt: "2026-12-26T00:00:00.000Z",
      isGitRepo: true,
      ecosystems: ["node-ts"],
      reports: [],
      summary: {
        totalFiles: 2,
        excludedFiles: 0,
        staleFileCount: 0,
        diffFileCount: 0,
        totalLines: 10,
        coveredLines: 8,
        lineCoveragePct: 80,
        totalBranches: 4,
        coveredBranches: 3,
        branchCoveragePct: 75,
        highRiskSymbolCount: 0,
        untestedErrorPathCount: 0,
        zeroCoverageExportCount: 0,
        survivingMutantCount: 0,
        totalAdvisories: 0,
        ecosystems: ["node-ts"],
      },
      files: [
        makeFile({ path: "a.ts", branchCoveragePct: 50, totalBranches: 2, coveredBranches: 1 }),
        makeFile({
          path: "b.ts",
          branchCoveragePct: 100,
          lineCoveragePct: 100,
          totalBranches: 2,
          coveredBranches: 2,
        }),
      ],
      warnings: [],
      testingSetupGaps: [],
    } satisfies WorkspaceAnalysis;

    expect(computeHighRiskKpi(analysis)).toEqual({
      count: 1,
      unitLabel: "file with high gaps",
    });
  });
});
