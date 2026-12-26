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
    inCurrentDiff: false,
    changedLinesInDiff: [],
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
    symbols: [],
    linkedTestFiles: ["ts-app/src/checkAge.test.ts"],
    survivingMutants: [],
    advisories: [],
    riskScore: 0,
    excluded: false,
  },
};

describe("SourceInspector component", () => {
  it("renders accessible gutter statuses, partial branch callout, stale banner, and linked tests", () => {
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

    // Partial branch callout pill appears inline and in the gap list
    expect(
      screen.getAllByText("1/2 paths executed (else branch missed)").length,
    ).toBeGreaterThanOrEqual(1);

    // Linked test file appears in Inspector sidebar
    expect(screen.getByText("ts-app/src/checkAge.test.ts")).toBeTruthy();

    // Advisory placeholder slot is mounted for T14
    expect(screen.getByTestId("advisory-panel-slot")).toBeTruthy();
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
    expect(screen.queryByTestId("advisory-panel-slot")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show inspector sidebar" }));
    expect(screen.getByTestId("advisory-panel-slot")).toBeTruthy();

    // Escape returns to queue
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
