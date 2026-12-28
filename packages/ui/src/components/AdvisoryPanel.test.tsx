// @vitest-environment jsdom
import type { AdvisoryItem, FileAnalysisRecord } from "@ata/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdvisoryPanel } from "./AdvisoryPanel";

afterEach(() => {
  cleanup();
});

const SAMPLE_ADVISORIES: AdvisoryItem[] = [
  {
    id: "a-branch",
    filePath: "ts-app/src/payment-client.ts",
    symbolName: "chargePayment",
    category: "partial-branch",
    severity: "medium",
    title: "Partial branch in retry guard",
    message: "Only true arm hit",
    remediationHint: "Add a unit test where shouldRetry evaluates to false.",
    startLine: 18,
    endLine: 20,
    linkedTestFiles: ["ts-app/tests/payment-client.test.ts"],
  },
  {
    id: "a-error",
    filePath: "ts-app/src/payment-client.ts",
    symbolName: "chargePayment",
    category: "untested-error-path",
    severity: "high",
    title: "Untested catch (GatewayError) block",
    message: "0 hits in catch block",
    remediationHint: "Mock the HTTP client to throw GatewayError and assert fallback behavior.",
    startLine: 28,
    endLine: 34,
    linkedTestFiles: ["ts-app/tests/payment-client.test.ts"],
  },
  {
    id: "a-export",
    filePath: "ts-app/src/payment-client.ts",
    symbolName: "refundPayment",
    category: "zero-coverage-export",
    severity: "critical",
    title: "Exported function has zero coverage",
    message: "0 executed lines",
    remediationHint: "Add tests exercising refundPayment success and failure responses.",
    startLine: 45,
    endLine: 60,
    linkedTestFiles: [],
  },
];

function makeFile(overrides: Partial<FileAnalysisRecord> = {}): FileAnalysisRecord {
  return {
    path: "ts-app/src/payment-client.ts",
    ecosystem: "node-ts",
    commits90d: 7,
    inCurrentDiff: true,
    changedLinesInDiff: [28, 29],
    isCoverageStale: false,
    coveredLines: [1, 2],
    uncoveredLines: [28, 29],
    totalLines: 4,
    lineCoveragePct: 50,
    totalBranches: 2,
    coveredBranches: 1,
    branchCoveragePct: 50,
    branches: [],
    symbols: [],
    linkedTestFiles: ["ts-app/tests/payment-client.test.ts"],
    survivingMutants: [],
    advisories: SAMPLE_ADVISORIES,
    riskScore: 18.4,
    excluded: false,
    ...overrides,
  };
}

describe("AdvisoryPanel component", () => {
  it("groups advisories by category, renders action bar slot & copyable test paths, and fires click-to-line callback", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const onSelectAdvisory = vi.fn();
    render(<AdvisoryPanel file={makeFile()} onSelectAdvisory={onSelectAdvisory} />);

    // Action bar slot ready for T15 & T17
    const actionBar = screen.getByTestId("advisory-action-bar");
    expect(actionBar.textContent).toContain("Export Checklist");
    expect(actionBar.textContent).toContain("Copy Agent Prompt");
    expect(actionBar.textContent).toContain("Run Mutation Audit");

    // Grouped sections rendered in priority order
    const errorGroup = screen.getByTestId("advisory-group-untested-error-path");
    const exportGroup = screen.getByTestId("advisory-group-zero-coverage-export");
    const branchGroup = screen.getByTestId("advisory-group-partial-branch");
    expect(errorGroup.textContent).toContain("L28–34");
    expect(errorGroup.textContent).toContain("high");
    expect(exportGroup.textContent).toContain("critical");
    expect(branchGroup.textContent).toContain("L18–20");

    // Clicking an advisory triggers navigation callback with full range metadata
    fireEvent.click(
      screen.getByRole("button", {
        name: /Jump to L28–34: Untested catch \(GatewayError\) block/i,
      }),
    );
    expect(onSelectAdvisory).toHaveBeenCalledWith(SAMPLE_ADVISORIES[1]);

    // Copy linked test path button calls clipboard
    fireEvent.click(
      screen.getByRole("button", { name: "Copy path ts-app/tests/payment-client.test.ts" }),
    );
    expect(writeText).toHaveBeenCalledWith("ts-app/tests/payment-client.test.ts");
  });

  it("displays a crisp 'No testing gaps detected' empty state for 100%-covered zero-risk files", () => {
    render(
      <AdvisoryPanel
        file={makeFile({
          riskScore: 0,
          advisories: [],
          uncoveredLines: [],
          lineCoveragePct: 100,
          branchCoveragePct: 100,
        })}
        onSelectAdvisory={vi.fn()}
      />,
    );

    const empty = screen.getByTestId("advisory-empty-state");
    expect(empty.textContent).toContain("No testing gaps detected");
  });

  it("wires Export Checklist, Copy Agent Prompt (with Copied! confirmation), and renders surviving-mutant group first", () => {
    const onExportChecklist = vi.fn();
    const onCopyAgentPrompt = vi.fn();
    const mutantAdvisory: AdvisoryItem = {
      id: "a-mutant",
      filePath: "ts-app/src/payment-client.ts",
      symbolName: "chargePayment",
      category: "surviving-mutant",
      severity: "high",
      title: "Surviving mutant: EqualityOperator (>= -> >)",
      message: "Tests passed when >= was mutated to >",
      remediationHint: "Add a boundary assertion for exact threshold equality.",
      startLine: 12,
      endLine: 12,
      linkedTestFiles: ["ts-app/tests/payment-client.test.ts"],
    };

    const { rerender } = render(
      <AdvisoryPanel
        file={makeFile({ advisories: [...SAMPLE_ADVISORIES, mutantAdvisory] })}
        onSelectAdvisory={vi.fn()}
        onExportChecklist={onExportChecklist}
        onCopyAgentPrompt={onCopyAgentPrompt}
      />,
    );

    // Surviving mutant group is rendered first in triage priority order
    const groupNodes = screen.getAllByTestId(/^advisory-group-/);
    expect(groupNodes[0]?.getAttribute("data-testid")).toBe("advisory-group-surviving-mutant");
    expect(groupNodes[0]?.textContent).toContain("EqualityOperator (>= -> >)");

    // Action bar buttons are enabled and invoke callbacks
    fireEvent.click(screen.getByRole("button", { name: "Export Checklist" }));
    expect(onExportChecklist).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Copy Agent Prompt" }));
    expect(onCopyAgentPrompt).toHaveBeenCalledWith();

    rerender(
      <AdvisoryPanel
        file={makeFile({ advisories: [...SAMPLE_ADVISORIES, mutantAdvisory] })}
        onSelectAdvisory={vi.fn()}
        onExportChecklist={onExportChecklist}
        onCopyAgentPrompt={onCopyAgentPrompt}
        isPromptCopied
      />,
    );
    expect(screen.getByRole("button", { name: "Copied!" })).toBeTruthy();
  });

  it("renders Run Mutation Audit loading state and dismissible unavailable notice banner", () => {
    const onRunMutationAudit = vi.fn();
    const onDismissMutationNotice = vi.fn();
    const setupHint =
      "StrykerJS is not installed in this workspace. Install it with: pnpm add -D @stryker-mutator/core @stryker-mutator/vitest-runner";

    const { rerender } = render(
      <AdvisoryPanel
        file={makeFile()}
        onSelectAdvisory={vi.fn()}
        onRunMutationAudit={onRunMutationAudit}
      />,
    );

    const runBtn = screen.getByRole("button", { name: "Run Mutation Audit" });
    fireEvent.click(runBtn);
    expect(onRunMutationAudit).toHaveBeenCalledTimes(1);

    rerender(
      <AdvisoryPanel
        file={makeFile()}
        onSelectAdvisory={vi.fn()}
        onRunMutationAudit={onRunMutationAudit}
        isRunningMutationAudit
      />,
    );
    const loadingBtn = screen.getByRole("button", { name: "Running Audit…" }) as HTMLButtonElement;
    expect(loadingBtn.disabled).toBe(true);

    rerender(
      <AdvisoryPanel
        file={makeFile()}
        onSelectAdvisory={vi.fn()}
        onRunMutationAudit={onRunMutationAudit}
        mutationNotice={setupHint}
        onDismissMutationNotice={onDismissMutationNotice}
      />,
    );
    const banner = screen.getByTestId("mutation-unavailable-banner");
    expect(banner.textContent).toContain(setupHint);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss mutation audit notice" }));
    expect(onDismissMutationNotice).toHaveBeenCalledTimes(1);
  });

  it("copies runnable test commands for node-ts and dotnet linked test files", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = render(<AdvisoryPanel file={makeFile()} onSelectAdvisory={vi.fn()} />);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Copy run command for ts-app/tests/payment-client.test.ts",
      }),
    );
    expect(writeText).toHaveBeenCalledWith("npx vitest run ts-app/tests/payment-client.test.ts");

    rerender(
      <AdvisoryPanel
        file={makeFile({
          ecosystem: "dotnet",
          linkedTestFiles: ["dotnet-api.Tests/DiscountCalculatorTests.cs"],
        })}
        onSelectAdvisory={vi.fn()}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", {
        name: "Copy run command for dotnet-api.Tests/DiscountCalculatorTests.cs",
      }),
    );
    expect(writeText).toHaveBeenCalledWith(
      'dotnet test --filter "FullyQualifiedName~DiscountCalculatorTests"',
    );
  });

  it("copies advisory path:line without triggering jump and renders Open in Editor link", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const onSelectAdvisory = vi.fn();
    render(
      <AdvisoryPanel
        file={makeFile()}
        workspacePath="/Users/dev/my repo"
        editorScheme="vscode"
        onSelectAdvisory={onSelectAdvisory}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy ts-app/src/payment-client.ts:28" }));
    expect(writeText).toHaveBeenCalledWith("ts-app/src/payment-client.ts:28");
    expect(onSelectAdvisory).not.toHaveBeenCalled();

    const editorLink = screen.getByRole("link", {
      name: "Open ts-app/src/payment-client.ts:28 in VS Code",
    });
    expect(editorLink.getAttribute("href")).toBe(
      "vscode://file/Users/dev/my%20repo/ts-app/src/payment-client.ts:28",
    );
  });
});
