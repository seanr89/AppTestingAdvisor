// @vitest-environment jsdom
import type { WorkspaceAnalysis } from "@ata/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportDiagnosticsPopover } from "./ReportDiagnosticsPopover";

afterEach(() => {
  cleanup();
});

function makeAnalysis(overrides: Partial<WorkspaceAnalysis> = {}): WorkspaceAnalysis {
  return {
    schemaVersion: "1.0.0",
    workspacePath: "/repo/polyglot-sample",
    workspaceName: "polyglot-sample",
    analyzedAt: "2026-12-28T12:00:00.000Z",
    isGitRepo: true,
    gitBranch: "main",
    ecosystems: ["node-ts", "dotnet"],
    reports: [
      {
        format: "istanbul-json",
        ecosystem: "node-ts",
        path: "ts-app/coverage/coverage-final.json",
        generatedAt: "2026-12-28T11:30:00.000Z",
        rebasedFrom: "/workspace/ci/ts-app",
        isStale: true,
        fileCount: 4,
      },
      {
        format: "cobertura-xml",
        ecosystem: "dotnet",
        path: "dotnet-api/TestResults/coverage.cobertura.xml",
        generatedAt: "2026-12-28T11:55:00.000Z",
        isStale: false,
        fileCount: 1,
      },
    ],
    summary: {
      totalFiles: 5,
      excludedFiles: 3,
      staleFileCount: 2,
      diffFileCount: 1,
      totalLines: 100,
      coveredLines: 72,
      lineCoveragePct: 72,
      totalBranches: 20,
      coveredBranches: 12,
      branchCoveragePct: 60,
      highRiskSymbolCount: 2,
      untestedErrorPathCount: 1,
      zeroCoverageExportCount: 0,
      survivingMutantCount: 0,
      totalAdvisories: 3,
      ecosystems: ["node-ts", "dotnet"],
    },
    files: [],
    warnings: ["Roslyn fallback warning"],
    testingSetupGaps: [],
    ...overrides,
  };
}

describe("ReportDiagnosticsPopover", () => {
  it("opens on click and shows all loaded reports, excludedFiles context, and stale notice", () => {
    const onRunCoverage = vi.fn();
    render(<ReportDiagnosticsPopover analysis={makeAnalysis()} onRunCoverage={onRunCoverage} />);

    const trigger = screen.getByTestId("report-diagnostics-trigger");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("workspace-stale-badge").textContent).toContain("2 Stale Files");
    expect(screen.queryByTestId("report-diagnostics-panel")).toBeNull();

    fireEvent.click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByTestId("report-diagnostics-panel");
    expect(trigger.getAttribute("aria-controls")).toBe(panel.id);

    // Summary context
    expect(panel.textContent).toContain("2 reports");
    expect(panel.textContent).toContain("Analyzed files");
    expect(panel.textContent).toContain("5");
    expect(panel.textContent).toContain("Excluded noise files");
    expect(panel.textContent).toContain("3");
    expect(panel.textContent).toContain("1 warning");

    // Report details
    expect(panel.textContent).toContain("Istanbul JSON");
    expect(panel.textContent).toContain("Node/TS");
    expect(panel.textContent).toContain("ts-app/coverage/coverage-final.json");
    expect(panel.textContent).toContain("4 files");
    expect(panel.textContent).toContain("Rebased from: /workspace/ci/ts-app");
    expect(panel.textContent).toContain("Stale");

    expect(panel.textContent).toContain("Cobertura XML");
    expect(panel.textContent).toContain(".NET");
    expect(panel.textContent).toContain("dotnet-api/TestResults/coverage.cobertura.xml");
    expect(panel.textContent).toContain("1 file");
    expect(panel.textContent).toContain("Fresh");

    // Timestamp rendered (not "Unknown")
    expect(panel.textContent).toContain("Generated:");
    expect(panel.textContent).not.toContain("Generated: Unknown");

    // Stale notice + action button
    const notice = screen.getByTestId("diagnostics-stale-notice");
    expect(notice.textContent).toContain("2 source files were modified after coverage generation");
    fireEvent.click(screen.getByRole("button", { name: "Run Coverage Now" }));
    expect(onRunCoverage).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("report-diagnostics-panel")).toBeNull();
  });

  it("shows empty state when no reports are loaded", () => {
    const empty = makeAnalysis({
      reports: [],
      warnings: [],
      summary: {
        ...makeAnalysis().summary,
        staleFileCount: 0,
        excludedFiles: 0,
        totalFiles: 0,
      },
    });
    render(<ReportDiagnosticsPopover analysis={empty} />);

    fireEvent.click(screen.getByTestId("report-diagnostics-trigger"));
    const panel = screen.getByTestId("report-diagnostics-panel");
    expect(panel.textContent).toContain("0 reports");
    expect(panel.textContent).toContain("No coverage reports loaded for this workspace.");
    expect(screen.queryByTestId("diagnostics-stale-notice")).toBeNull();
  });

  it("closes on Escape (returning focus to trigger), close button, and outside click", () => {
    render(
      <div>
        <ReportDiagnosticsPopover analysis={makeAnalysis()} />
        <button type="button">Outside</button>
      </div>,
    );

    const trigger = screen.getByTestId("report-diagnostics-trigger");

    // Escape closes and restores focus to trigger
    fireEvent.click(trigger);
    expect(screen.getByTestId("report-diagnostics-panel")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("report-diagnostics-panel")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Close button closes and restores focus to trigger
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: "Close report diagnostics" }));
    expect(screen.queryByTestId("report-diagnostics-panel")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Outside click closes
    fireEvent.click(trigger);
    expect(screen.getByTestId("report-diagnostics-panel")).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByTestId("report-diagnostics-panel")).toBeNull();
  });
});
