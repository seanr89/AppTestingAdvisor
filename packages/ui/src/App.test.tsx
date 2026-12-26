// @vitest-environment jsdom
import type { TransportClient, WorkspaceAnalysis } from "@ata/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
});

function makeAnalysis(files: WorkspaceAnalysis["files"], diffFileCount: number): WorkspaceAnalysis {
  return {
    schemaVersion: "1.0.0",
    workspacePath: "/repo",
    workspaceName: "polyglot-sample",
    analyzedAt: "2026-12-26T00:00:00.000Z",
    isGitRepo: true,
    gitBranch: "feature/m2-ui",
    ecosystems: ["node-ts", "dotnet"],
    reports: [
      {
        format: "istanbul-json",
        ecosystem: "node-ts",
        path: "golden-reports/coverage-final.json",
        isStale: true,
        fileCount: files.length,
      },
    ],
    summary: {
      totalFiles: files.length,
      excludedFiles: 0,
      staleFileCount: files.filter((f) => f.isCoverageStale).length,
      diffFileCount,
      totalLines: 10,
      coveredLines: 7,
      lineCoveragePct: 70,
      totalBranches: 4,
      coveredBranches: 2,
      branchCoveragePct: 50,
      highRiskSymbolCount: 1,
      untestedErrorPathCount: 1,
      zeroCoverageExportCount: 0,
      survivingMutantCount: 0,
      totalAdvisories: 1,
      ecosystems: ["node-ts", "dotnet"],
    },
    files,
    warnings: [],
  };
}

const DIFF_FILE = {
  path: "ts-app/src/payment-client.ts",
  ecosystem: "node-ts" as const,
  commits90d: 8,
  inCurrentDiff: true,
  changedLinesInDiff: [10, 11],
  isCoverageStale: true,
  coveredLines: [1, 2],
  uncoveredLines: [10, 11],
  totalLines: 4,
  lineCoveragePct: 50,
  totalBranches: 2,
  coveredBranches: 1,
  branchCoveragePct: 50,
  branches: [],
  symbols: [],
  linkedTestFiles: [],
  survivingMutants: [],
  advisories: [],
  riskScore: 18.2,
  excluded: false,
};

const OTHER_FILE = {
  ...DIFF_FILE,
  path: "dotnet-api/DiscountCalculator.cs",
  ecosystem: "dotnet" as const,
  inCurrentDiff: false,
  changedLinesInDiff: [],
  isCoverageStale: false,
  riskScore: 11.4,
};

function makeTransport(getAnalysisImpl: TransportClient["getAnalysis"]): TransportClient {
  return {
    getHealth: vi.fn().mockResolvedValue({ ok: true, version: "0.1.0" }),
    listRecentWorkspaces: vi.fn().mockResolvedValue([]),
    listDirectories: vi
      .fn()
      .mockResolvedValue({ currentPath: "/repo", parentPath: "/", entries: [] }),
    selectWorkspace: vi.fn().mockResolvedValue(makeAnalysis([DIFF_FILE, OTHER_FILE], 1)),
    getAnalysis: getAnalysisImpl,
    getFileDetail: vi.fn(),
    startCoverageRun: vi.fn(),
    startMutationAudit: vi.fn(),
    cancelRun: vi.fn(),
    subscribeRunLogs: vi.fn().mockReturnValue(() => {}),
    exportArtifact: vi.fn(),
  };
}

describe("App Git Diff Only toggle", () => {
  it("calls transport.getAnalysis with diffOnly when toggling between All Files and Git Diff Only", async () => {
    const allAnalysis = makeAnalysis([DIFF_FILE, OTHER_FILE], 1);
    const diffAnalysis = makeAnalysis([DIFF_FILE], 1);

    const getAnalysis = vi
      .fn<TransportClient["getAnalysis"]>()
      .mockImplementation((_path, options) =>
        Promise.resolve(options?.diffOnly ? diffAnalysis : allAnalysis),
      );

    render(<App transport={makeTransport(getAnalysis)} />);

    // Wait for initial load
    await waitFor(() => {
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
      expect(screen.getByText("DiscountCalculator.cs")).toBeTruthy();
    });

    // Workspace header highlights stale files clearly
    expect(screen.getByTestId("workspace-stale-badge").textContent).toContain("1 Stale File");

    // Toggle to Git Diff Only
    fireEvent.click(screen.getByRole("button", { name: /Git Diff Only/i }));

    await waitFor(() => {
      expect(getAnalysis).toHaveBeenCalledWith("/repo", { diffOnly: true });
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
      expect(screen.queryByText("DiscountCalculator.cs")).toBeNull();
    });

    // Toggle back to All Files
    fireEvent.click(screen.getByRole("button", { name: "All Files" }));

    await waitFor(() => {
      expect(getAnalysis).toHaveBeenCalledWith("/repo", { diffOnly: false });
      expect(screen.getByText("DiscountCalculator.cs")).toBeTruthy();
    });
  });
});
