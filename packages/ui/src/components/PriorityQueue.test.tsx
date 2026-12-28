// @vitest-environment jsdom
import type { FileAnalysisRecord } from "@ata/shared";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filterPriorityQueueRows, PriorityQueue } from "./PriorityQueue";

afterEach(() => {
  cleanup();
});

const SAMPLE_FILES: FileAnalysisRecord[] = [
  {
    path: "ts-app/src/pricing.ts",
    ecosystem: "node-ts",
    commits90d: 9,
    inCurrentDiff: true,
    changedLinesInDiff: [12, 13],
    isCoverageStale: false,
    coveredLines: [1, 2, 3],
    uncoveredLines: [4],
    totalLines: 4,
    lineCoveragePct: 75,
    totalBranches: 4,
    coveredBranches: 2,
    branchCoveragePct: 50,
    branches: [],
    symbols: [
      {
        id: "sym-price",
        name: "calculateDiscount",
        kind: "function",
        visibility: "public",
        isExported: true,
        isEndpoint: false,
        startLine: 5,
        endLine: 30,
        parameters: ["subtotal"],
        cyclomaticComplexity: 6,
        coveredLines: 3,
        uncoveredLines: 1,
        totalLines: 4,
        coveredBranches: 2,
        uncoveredBranches: 2,
        totalBranches: 4,
        survivingMutants: 0,
        riskScore: 14.2,
        riskBreakdown: {
          gapFactor: 2.5,
          complexityFactor: 2.81,
          churnWeight: 1.62,
          visibilityWeight: 1.25,
          cyclomaticComplexity: 6,
          uncoveredBranches: 2,
          commits90d: 9,
          inCurrentDiff: true,
        },
      },
    ],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
    topAdvisoryCategory: "partial-branch",
    riskScore: 14.2,
    excluded: false,
  },
  {
    path: "dotnet-api/Controllers/OrderController.cs",
    ecosystem: "dotnet",
    commits90d: 3,
    inCurrentDiff: false,
    changedLinesInDiff: [],
    isCoverageStale: true,
    coveredLines: [1, 2],
    uncoveredLines: [3, 4],
    totalLines: 4,
    lineCoveragePct: 50,
    totalBranches: 6,
    coveredBranches: 2,
    branchCoveragePct: 33.3,
    branches: [],
    symbols: [
      {
        id: "sym-order",
        name: "CreateOrderAsync",
        kind: "endpoint",
        visibility: "public",
        isExported: true,
        isEndpoint: true,
        startLine: 10,
        endLine: 55,
        parameters: ["request"],
        cyclomaticComplexity: 11,
        coveredLines: 2,
        uncoveredLines: 2,
        totalLines: 4,
        coveredBranches: 2,
        uncoveredBranches: 4,
        totalBranches: 6,
        survivingMutants: 0,
        riskScore: 22.8,
        riskBreakdown: {
          gapFactor: 4.5,
          complexityFactor: 3.58,
          churnWeight: 1.13,
          visibilityWeight: 1.25,
          cyclomaticComplexity: 11,
          uncoveredBranches: 4,
          commits90d: 3,
          inCurrentDiff: false,
        },
      },
    ],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
    topAdvisoryCategory: "untested-error-path",
    riskScore: 22.8,
    excluded: false,
  },
  {
    path: "ts-app/src/z-clean.ts",
    ecosystem: "node-ts",
    commits90d: 1,
    inCurrentDiff: false,
    changedLinesInDiff: [],
    isCoverageStale: false,
    coveredLines: [1, 2],
    uncoveredLines: [],
    totalLines: 2,
    lineCoveragePct: 100,
    totalBranches: 2,
    coveredBranches: 2,
    branchCoveragePct: 100,
    branches: [],
    symbols: [],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
    riskScore: 0,
    excluded: false,
  },
  {
    path: "ts-app/src/a-clean.ts",
    ecosystem: "node-ts",
    commits90d: 1,
    inCurrentDiff: false,
    changedLinesInDiff: [],
    isCoverageStale: false,
    coveredLines: [1, 2],
    uncoveredLines: [],
    totalLines: 2,
    lineCoveragePct: 100,
    totalBranches: 2,
    coveredBranches: 2,
    branchCoveragePct: 100,
    branches: [],
    symbols: [],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
    riskScore: 0,
    excluded: false,
  },
];

describe("filterPriorityQueueRows", () => {
  it("filters by ecosystem, search query, and staleOnly flag", () => {
    expect(
      filterPriorityQueueRows(SAMPLE_FILES, { ecosystem: "node-ts", search: "" }),
    ).toHaveLength(3);
    expect(
      filterPriorityQueueRows(SAMPLE_FILES, { ecosystem: "all", search: "controller" }),
    ).toHaveLength(1);
    expect(
      filterPriorityQueueRows(SAMPLE_FILES, { ecosystem: "all", search: "", staleOnly: true }),
    ).toHaveLength(1);
  });
});

describe("PriorityQueue component", () => {
  it("sorts by riskScore descending with path ascending tie-break and renders M2 columns", () => {
    const onSelectFile = vi.fn();
    render(
      <PriorityQueue
        files={SAMPLE_FILES}
        ecosystems={["dotnet", "node-ts"]}
        selectedFilePath={null}
        onSelectFile={onSelectFile}
      />,
    );

    const bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows).toHaveLength(4);
    expect(within(bodyRows[0] as HTMLElement).getByText("OrderController.cs")).toBeTruthy();
    expect(within(bodyRows[0] as HTMLElement).getByText("Stale")).toBeTruthy();
    expect(within(bodyRows[0] as HTMLElement).getByText("untested-error-path")).toBeTruthy();
    expect(within(bodyRows[0] as HTMLElement).getByText("11")).toBeTruthy();
    expect((bodyRows[0] as HTMLElement).getAttribute("data-stale")).toBe("true");

    expect(within(bodyRows[1] as HTMLElement).getByText("pricing.ts")).toBeTruthy();
    expect(within(bodyRows[1] as HTMLElement).getByText("Diff")).toBeTruthy();
    expect(within(bodyRows[1] as HTMLElement).getByText("partial-branch")).toBeTruthy();
    expect(within(bodyRows[1] as HTMLElement).getByText("6")).toBeTruthy();

    // Zero-risk files tie-break alphabetically by path ascending
    expect(within(bodyRows[2] as HTMLElement).getByText("a-clean.ts")).toBeTruthy();
    expect(within(bodyRows[3] as HTMLElement).getByText("z-clean.ts")).toBeTruthy();

    // Filter by Node/TS pill
    fireEvent.click(screen.getByRole("button", { name: /Node\/TS/i }));
    const filteredRows = screen.getAllByRole("row").slice(1);
    expect(filteredRows).toHaveLength(3);
    expect(within(filteredRows[0] as HTMLElement).getByText("pricing.ts")).toBeTruthy();

    // Clicking the row opens the inspector for that file
    fireEvent.click(filteredRows[0] as HTMLElement);
    expect(onSelectFile).toHaveBeenCalledWith("ts-app/src/pricing.ts");

    // Reset filter and sort ascending by Line Cov
    fireEvent.click(screen.getByRole("button", { name: /All/i }));
    fireEvent.click(screen.getByRole("button", { name: /Line Cov/i }));
    const sortedRows = screen.getAllByRole("row").slice(1);
    expect(within(sortedRows[0] as HTMLElement).getByText("OrderController.cs")).toBeTruthy();
  });

  it("opens an accessible Risk Score Breakdown popover on focus/hover showing exact factor values", () => {
    const onSelectFile = vi.fn();
    render(
      <PriorityQueue
        files={SAMPLE_FILES}
        ecosystems={["dotnet", "node-ts"]}
        selectedFilePath={null}
        onSelectFile={onSelectFile}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: /Risk score 22\.8 for OrderController\.cs/i,
    });
    fireEvent.focus(trigger);

    const popover = screen.getByTestId("risk-breakdown-popover");
    expect(popover.getAttribute("role")).toBe("tooltip");
    expect(popover.textContent).toContain("CreateOrderAsync");
    expect(popover.textContent).toContain("gapFactor");
    expect(popover.textContent).toContain("4.50");
    expect(popover.textContent).toContain("complexityFactor");
    expect(popover.textContent).toContain("3.58");
    expect(popover.textContent).toContain("churnWeight");
    expect(popover.textContent).toContain("1.13");
    expect(popover.textContent).toContain("visibilityWeight");
    expect(popover.textContent).toContain("1.25");

    // Escape dismisses popover cleanly
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("risk-breakdown-popover")).toBeNull();
  });

  it("renders Flutter/Dart filter pill and badge accurately", () => {
    const baseClean = SAMPLE_FILES[2];
    const baseNode = SAMPLE_FILES[0];
    if (!baseClean || !baseNode) {
      throw new Error("Expected sample fixture records");
    }
    const dartFile: FileAnalysisRecord = {
      ...baseClean,
      path: "mobile_app/lib/billing_service.dart",
      ecosystem: "flutter-dart",
    };

    render(
      <PriorityQueue
        files={[dartFile, baseNode]}
        ecosystems={["flutter-dart", "node-ts"]}
        selectedFilePath={null}
        onSelectFile={vi.fn()}
      />,
    );

    const dartPill = screen.getByRole("button", { name: /Flutter\/Dart/i });
    fireEvent.click(dartPill);
    const bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows).toHaveLength(1);
    expect(within(bodyRows[0] as HTMLElement).getByText("billing_service.dart")).toBeTruthy();
    expect(within(bodyRows[0] as HTMLElement).getByText("Flutter/Dart")).toBeTruthy();
  });
});
