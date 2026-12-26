// @vitest-environment jsdom
import type { FileDetailResponse } from "@ata/shared";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SourceInspector } from "./SourceInspector";

afterEach(() => {
  cleanup();
});

const SAMPLE_DETAIL: FileDetailResponse = {
  language: "typescript",
  content: [
    "export function checkAge(age: number): boolean {",
    "  if (age >= 18) {",
    "    return true;",
    "  }",
    "  return false;",
    "}",
  ].join("\n"),
  file: {
    path: "ts-app/src/checkAge.ts",
    ecosystem: "node-ts",
    commits90d: 5,
    inCurrentDiff: true,
    changedLinesInDiff: [2, 3],
    isCoverageStale: true,
    sourceMtimeMs: 1_766_740_000_000,
    reportMtimeMs: 1_766_730_000_000,
    coveredLines: [1, 2, 3],
    uncoveredLines: [5],
    lineHits: { "1": 4, "2": 4, "3": 4, "5": 0 },
    totalLines: 4,
    lineCoveragePct: 75,
    totalBranches: 2,
    coveredBranches: 1,
    branchCoveragePct: 50,
    branches: [
      {
        id: "b1",
        line: 2,
        kind: "if",
        hits: [4, 0],
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
        missedDescription: "1/2 paths executed (else branch missed)",
      },
    ],
    symbols: [
      {
        id: "sym-checkAge",
        name: "checkAge",
        kind: "function",
        visibility: "public",
        isExported: true,
        isEndpoint: false,
        startLine: 1,
        endLine: 6,
        parameters: ["age"],
        cyclomaticComplexity: 2,
        coveredLines: 3,
        uncoveredLines: 1,
        totalLines: 4,
        coveredBranches: 1,
        uncoveredBranches: 1,
        totalBranches: 2,
        survivingMutants: 0,
        riskScore: 7.5,
        riskBreakdown: {
          gapFactor: 1.5,
          complexityFactor: 1.58,
          churnWeight: 2.53,
          visibilityWeight: 1.25,
          cyclomaticComplexity: 2,
          uncoveredBranches: 1,
          commits90d: 5,
          inCurrentDiff: true,
        },
      },
    ],
    linkedTestFiles: ["ts-app/src/checkAge.test.ts"],
    survivingMutants: [],
    advisories: [
      {
        id: "adv-1",
        filePath: "ts-app/src/checkAge.ts",
        symbolId: "sym-checkAge",
        symbolName: "checkAge",
        category: "partial-branch",
        severity: "medium",
        title: "Partial branch on age check",
        message: "Else arm missed",
        remediationHint: "Add a test case for age < 18.",
        startLine: 4,
        endLine: 5,
        linkedTestFiles: ["ts-app/src/checkAge.test.ts"],
      },
    ],
    riskScore: 7.5,
    topAdvisoryCategory: "partial-branch",
    excluded: false,
  },
};

describe("SourceInspector component", () => {
  it("renders accessible gutter statuses, blue diff bar, stale banner, AdvisoryPanel, and symbol breakdown", () => {
    const onBack = vi.fn();
    const { container } = render(
      <SourceInspector detail={SAMPLE_DETAIL} isLoading={false} error={null} onBack={onBack} />,
    );

    // Stale coverage warning banner is visible
    expect(screen.getByRole("alert").textContent).toContain("Stale coverage report:");

    // Accessible gutter states
    expect(
      container.querySelector('[data-line-number="1"]')?.getAttribute("data-coverage-status"),
    ).toBe("covered");
    expect(
      container.querySelector('[data-line-number="2"]')?.getAttribute("data-coverage-status"),
    ).toBe("partial-branch");
    expect(
      container.querySelector('[data-line-number="5"]')?.getAttribute("data-coverage-status"),
    ).toBe("uncovered");

    // Subtle blue diff indicator marks changedLinesInDiff
    expect(container.querySelector('[data-line-number="2"]')?.getAttribute("data-in-diff")).toBe(
      "true",
    );
    expect(container.querySelector('[data-line-number="3"]')?.getAttribute("data-in-diff")).toBe(
      "true",
    );
    expect(
      container.querySelector('[data-line-number="5"]')?.getAttribute("data-in-diff"),
    ).toBeNull();

    // Partial branch callout pill appears inline and in the gap list
    expect(
      screen.getAllByText("1/2 paths executed (else branch missed)").length,
    ).toBeGreaterThanOrEqual(1);

    // AdvisoryPanel mounted with linked test file and action bar slot
    expect(screen.getByTestId("advisory-panel")).toBeTruthy();
    expect(screen.getByTestId("advisory-action-bar")).toBeTruthy();
    expect(screen.getByText("ts-app/src/checkAge.test.ts")).toBeTruthy();

    // Clicking an advisory highlights its exact line range (lines 4–5)
    fireEvent.click(screen.getByRole("button", { name: /Jump to L4–5: Partial branch/i }));
    expect(
      container.querySelector('[data-line-number="4"]')?.getAttribute("data-highlighted"),
    ).toBe("true");
    expect(
      container.querySelector('[data-line-number="5"]')?.getAttribute("data-highlighted"),
    ).toBe("true");

    // Symbol Risk Breakdown popover works from the sidebar symbol list
    const symTrigger = screen.getByRole("button", {
      name: /Risk score 7\.5 for symbol checkAge/i,
    });
    fireEvent.focus(symTrigger);
    expect(screen.getByTestId("risk-breakdown-popover").textContent).toContain("visibilityWeight");
  });

  it("supports j/k keyboard navigation between coverage gaps and Escape to return to queue", () => {
    const onBack = vi.fn();
    render(
      <SourceInspector detail={SAMPLE_DETAIL} isLoading={false} error={null} onBack={onBack} />,
    );

    expect(screen.getByText("2 gaps")).toBeTruthy();

    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByText("Gap 1/2")).toBeTruthy();

    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByText("Gap 2/2")).toBeTruthy();

    fireEvent.keyDown(window, { key: "k" });
    expect(screen.getByText("Gap 1/2")).toBeTruthy();

    // Toggle sidebar off & back on
    fireEvent.click(screen.getByRole("button", { name: "Hide inspector sidebar" }));
    expect(screen.queryByTestId("advisory-panel")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show inspector sidebar" }));
    expect(screen.getByTestId("advisory-panel")).toBeTruthy();

    // Escape returns to queue
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("renders surviving-mutant gutter marker, original -> replacement inline callout, and per-symbol prompt copy button", () => {
    const onCopyAgentPrompt = vi.fn();
    const detailWithMutant: FileDetailResponse = {
      ...SAMPLE_DETAIL,
      file: {
        ...SAMPLE_DETAIL.file,
        survivingMutants: [
          {
            id: "mut-1",
            mutatorName: "EqualityOperator",
            status: "Survived",
            original: "age >= 18",
            replacement: "age > 18",
            description: "Boundary mutation survived",
            startLine: 2,
            endLine: 2,
            symbolId: "sym-checkAge",
            symbolName: "checkAge",
          },
        ],
        advisories: [
          ...SAMPLE_DETAIL.file.advisories,
          {
            id: "adv-mut-1",
            filePath: "ts-app/src/checkAge.ts",
            symbolId: "sym-checkAge",
            symbolName: "checkAge",
            category: "surviving-mutant",
            severity: "high",
            title: "Surviving mutant on age threshold",
            message: "age >= 18 mutated to age > 18 passed all tests",
            remediationHint: "Add a test asserting checkAge(18) returns true.",
            startLine: 2,
            endLine: 2,
            linkedTestFiles: ["ts-app/src/checkAge.test.ts"],
          },
        ],
      },
    };

    const { container } = render(
      <SourceInspector
        detail={detailWithMutant}
        isLoading={false}
        error={null}
        onBack={vi.fn()}
        onCopyAgentPrompt={onCopyAgentPrompt}
      />,
    );

    // Gutter marker & row attribute on line 2
    const row2 = container.querySelector('[data-line-number="2"]');
    expect(row2?.getAttribute("data-surviving-mutant")).toBe("true");
    expect(screen.getByTestId("mutant-gutter-line-2")).toBeTruthy();

    // Inline callout shows original -> replacement
    const callout = screen.getByTestId("mutant-inline-callout");
    expect(callout.textContent).toContain("age >= 18 -> age > 18");

    // Legend shows surviving mutant count
    expect(screen.getByText("Surviving mutant (1)")).toBeTruthy();

    // Surviving mutant advisory appears first in AdvisoryPanel and jumps to line 2
    expect(screen.getByTestId("advisory-group-surviving-mutant")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: /Jump to L2: Surviving mutant on age threshold/i }),
    );
    expect(row2?.getAttribute("data-highlighted")).toBe("true");

    // Per-symbol copy prompt action passes symbolId
    fireEvent.click(screen.getByRole("button", { name: "Copy agent prompt for checkAge" }));
    expect(onCopyAgentPrompt).toHaveBeenCalledWith("sym-checkAge");
  });
});
