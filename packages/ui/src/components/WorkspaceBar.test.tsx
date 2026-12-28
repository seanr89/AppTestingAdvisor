// @vitest-environment jsdom
import type { DetectedRunnerCommand, WorkspaceAnalysis } from "@ata/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceBar } from "./WorkspaceBar";

afterEach(() => {
  cleanup();
});

const SAMPLE_ANALYSIS: WorkspaceAnalysis = {
  schemaVersion: "1.0.0",
  workspacePath: "/repo/polyglot-sample",
  workspaceName: "polyglot-sample",
  analyzedAt: "2026-12-28T10:00:00.000Z",
  isGitRepo: true,
  gitBranch: "main",
  ecosystems: ["node-ts", "dotnet"],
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
    ecosystems: ["node-ts", "dotnet"],
  },
  files: [],
  warnings: [],
  testingSetupGaps: [],
};

const POLYGLOT_COMMANDS: DetectedRunnerCommand[] = [
  {
    label: "Vitest coverage (ts-app)",
    ecosystem: "node-ts",
    projectPath: "ts-app",
    displayCommand: "npx vitest run --coverage",
  },
  {
    label: "dotnet test coverage (dotnet-api)",
    ecosystem: "dotnet",
    projectPath: "dotnet-api",
    displayCommand: 'dotnet test DotNetApi.sln "--collect:XPlat Code Coverage"',
  },
];

describe("WorkspaceBar multi-project runner picker", () => {
  it("lists detected polyglot commands and passes ecosystem and projectPath when selected", () => {
    const onRunCoverage = vi.fn();

    render(
      <WorkspaceBar
        analysis={SAMPLE_ANALYSIS}
        diffOnly={false}
        isRefreshing={false}
        runnerCommands={POLYGLOT_COMMANDS}
        onToggleDiffOnly={vi.fn()}
        onRunCoverage={onRunCoverage}
        onOpenPicker={vi.fn()}
        onRefresh={vi.fn()}
        onLogoClick={vi.fn()}
      />,
    );

    // Primary split button runs the default (first) detected command
    fireEvent.click(screen.getByRole("button", { name: "Run Coverage Now" }));
    expect(onRunCoverage).toHaveBeenCalledWith({
      ecosystem: "node-ts",
      projectPath: "ts-app",
    });

    // Open dropdown and select the .NET runner
    fireEvent.click(
      screen.getByRole("button", { name: "Select coverage runner or custom command" }),
    );
    expect(screen.getByTestId("runner-picker-menu")).toBeTruthy();
    expect(screen.getByText("Vitest coverage (ts-app)")).toBeTruthy();
    expect(screen.getByText("dotnet test coverage (dotnet-api)")).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /dotnet test coverage \(dotnet-api\)/i }));
    expect(onRunCoverage).toHaveBeenLastCalledWith({
      ecosystem: "dotnet",
      projectPath: "dotnet-api",
    });
    expect(screen.queryByTestId("runner-picker-menu")).toBeNull();
  });

  it("submits custom commands and surfaces 400 validation errors inline without closing the form", async () => {
    const onRunCoverage = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Command override contains forbidden shell metacharacter ";".'),
      )
      .mockResolvedValueOnce(undefined);

    render(
      <WorkspaceBar
        analysis={SAMPLE_ANALYSIS}
        diffOnly={false}
        isRefreshing={false}
        runnerCommands={POLYGLOT_COMMANDS}
        onToggleDiffOnly={vi.fn()}
        onRunCoverage={onRunCoverage}
        onOpenPicker={vi.fn()}
        onRefresh={vi.fn()}
        onLogoClick={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Select coverage runner or custom command" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /Custom command/i }));

    const input = screen.getByLabelText("Custom coverage command");
    fireEvent.change(input, { target: { value: "npx vitest; rm -rf /" } });
    fireEvent.click(screen.getByRole("button", { name: "Run Command" }));

    await waitFor(() => {
      expect(onRunCoverage).toHaveBeenCalledWith({
        command: "npx vitest; rm -rf /",
      });
      expect(screen.getByTestId("custom-command-error").textContent).toContain(
        'forbidden shell metacharacter ";"',
      );
    });

    // Form remains open so user can fix the command and pick a working directory
    fireEvent.change(input, { target: { value: "npx vitest run --coverage" } });
    fireEvent.change(screen.getByLabelText("Working directory"), { target: { value: "ts-app" } });
    fireEvent.click(screen.getByRole("button", { name: "Run Command" }));

    await waitFor(() => {
      expect(onRunCoverage).toHaveBeenLastCalledWith({
        command: "npx vitest run --coverage",
        projectPath: "ts-app",
      });
      expect(screen.queryByTestId("runner-picker-menu")).toBeNull();
    });
  });
});
