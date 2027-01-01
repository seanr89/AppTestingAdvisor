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

  it("searches by symbol name case-insensitively", () => {
    const byExact = filterPriorityQueueRows(SAMPLE_FILES, {
      ecosystem: "all",
      search: "CreateOrderAsync",
    });
    expect(byExact).toHaveLength(1);
    expect(byExact[0]?.path).toBe("dotnet-api/Controllers/OrderController.cs");

    const byLower = filterPriorityQueueRows(SAMPLE_FILES, {
      ecosystem: "all",
      search: "calculatediscount",
    });
    expect(byLower).toHaveLength(1);
    expect(byLower[0]?.path).toBe("ts-app/src/pricing.ts");
  });

  it("filters by advisory category across topAdvisoryCategory and advisories list", () => {
    const baseClean = SAMPLE_FILES[2];
    if (!baseClean) {
      throw new Error("Expected sample fixture record");
    }
    const mutantFile: FileAnalysisRecord = {
      ...baseClean,
      path: "ts-app/src/mutant.ts",
      topAdvisoryCategory: "partial-branch",
      advisories: [
        {
          id: "adv-1",
          filePath: "ts-app/src/mutant.ts",
          category: "surviving-mutant",
          severity: "high",
          title: "Boundary mutant survived",
          message: "Condition mutated",
          remediationHint: "Add boundary assertion",
          startLine: 1,
          endLine: 1,
          linkedTestFiles: [],
        },
      ],
    };

    expect(
      filterPriorityQueueRows(SAMPLE_FILES, {
        ecosystem: "all",
        search: "",
        advisoryCategory: "untested-error-path",
      }).map((f) => f.path),
    ).toEqual(["dotnet-api/Controllers/OrderController.cs"]);

    expect(
      filterPriorityQueueRows([...SAMPLE_FILES, mutantFile], {
        ecosystem: "all",
        search: "",
        advisoryCategory: "surviving-mutant",
      }).map((f) => f.path),
    ).toEqual(["ts-app/src/mutant.ts"]);
  });

  it("filters by gapFilter status (has-gaps, zero-cov, uncovered-branches, high-risk)", () => {
    const baseClean = SAMPLE_FILES[2];
    if (!baseClean) {
      throw new Error("Expected sample fixture record");
    }
    const zeroCovFile: FileAnalysisRecord = {
      ...baseClean,
      path: "ts-app/src/untested.ts",
      coveredLines: [],
      uncoveredLines: [1, 2],
      lineCoveragePct: 0,
      coveredBranches: 0,
      totalBranches: 2,
      branchCoveragePct: 0,
      riskScore: 8.5,
    };
    const dataset = [...SAMPLE_FILES, zeroCovFile];

    expect(
      filterPriorityQueueRows(dataset, {
        ecosystem: "all",
        search: "",
        gapFilter: "has-gaps",
      }),
    ).toHaveLength(3);

    expect(
      filterPriorityQueueRows(dataset, {
        ecosystem: "all",
        search: "",
        gapFilter: "zero-cov",
      }).map((f) => f.path),
    ).toEqual(["ts-app/src/untested.ts"]);

    expect(
      filterPriorityQueueRows(dataset, {
        ecosystem: "all",
        search: "",
        gapFilter: "uncovered-branches",
      }),
    ).toHaveLength(3);

    expect(
      filterPriorityQueueRows(dataset, {
        ecosystem: "all",
        search: "",
        gapFilter: "high-risk",
      }).map((f) => f.path),
    ).toEqual([
      "ts-app/src/pricing.ts",
      "dotnet-api/Controllers/OrderController.cs",
      "ts-app/src/untested.ts",
    ]);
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

  it("supports advisory category dropdown, gap status chips, and Reset Filters", () => {
    const baseClean = SAMPLE_FILES[2];
    if (!baseClean) {
      throw new Error("Expected sample fixture record");
    }
    const zeroCovFile: FileAnalysisRecord = {
      ...baseClean,
      path: "ts-app/src/zero.ts",
      coveredLines: [],
      uncoveredLines: [1, 2],
      lineCoveragePct: 0,
      coveredBranches: 0,
      totalBranches: 2,
      branchCoveragePct: 0,
      riskScore: 4,
    };

    render(
      <PriorityQueue
        files={[...SAMPLE_FILES, zeroCovFile]}
        ecosystems={["dotnet", "node-ts"]}
        selectedFilePath={null}
        onSelectFile={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /Reset Filters/i })).toBeNull();

    // Filter by Has Gaps
    fireEvent.click(screen.getByRole("button", { name: /Has Gaps/i }));
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(3);
    expect(screen.getByRole("button", { name: /Reset Filters/i })).toBeTruthy();

    // Filter by Zero Cov
    fireEvent.click(screen.getByRole("button", { name: /Zero Cov/i }));
    let bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows).toHaveLength(1);
    expect(within(bodyRows[0] as HTMLElement).getByText("zero.ts")).toBeTruthy();

    // Reset all filters
    fireEvent.click(screen.getByRole("button", { name: /Reset Filters/i }));
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(5);

    // Filter by advisory category dropdown
    const select = screen.getByLabelText("Filter by advisory category");
    fireEvent.change(select, { target: { value: "untested-error-path" } });
    bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows).toHaveLength(1);
    expect(within(bodyRows[0] as HTMLElement).getByText("OrderController.cs")).toBeTruthy();

    // Search by symbol name combined with mismatched category shows empty state + reset
    const searchInput = screen.getByLabelText("Filter files by path or symbol name");
    fireEvent.change(searchInput, { target: { value: "calculateDiscount" } });
    expect(screen.getByText("No files match the current filters.")).toBeTruthy();
    const resetButtons = screen.getAllByRole("button", { name: /Reset Filters/i });
    expect(resetButtons.length).toBeGreaterThanOrEqual(2);
    const firstReset = resetButtons[0];
    if (firstReset) {
      fireEvent.click(firstReset);
    }
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(5);
  });

  it("supports /, j/k, arrow keys, and Enter keyboard navigation without interfering with inputs", () => {
    const onSelectFile = vi.fn();
    render(
      <PriorityQueue
        files={SAMPLE_FILES}
        ecosystems={["dotnet", "node-ts"]}
        selectedFilePath={null}
        onSelectFile={onSelectFile}
      />,
    );

    const searchInput = screen.getByLabelText("Filter files by path or symbol name");
    expect(document.activeElement).not.toBe(searchInput);

    // '/' focuses search input
    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(searchInput);

    // Typing 'j' inside search input must not activate a row
    fireEvent.keyDown(searchInput, { key: "j" });
    expect(screen.getAllByRole("row").slice(1)[0]?.getAttribute("data-active")).toBeNull();

    // Escape blurs search input so keyboard nav works again
    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(document.activeElement).not.toBe(searchInput);

    // 'j' moves active row highlight to first row, then second row
    fireEvent.keyDown(window, { key: "j" });
    let bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows[0]?.getAttribute("data-active")).toBe("true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows[1]?.getAttribute("data-active")).toBe("true");

    // 'k' moves back up to first row
    fireEvent.keyDown(window, { key: "k" });
    bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows[0]?.getAttribute("data-active")).toBe("true");

    // Enter on a toolbar button must NOT hijack to open the active row
    const staleButton = screen.getByRole("button", { name: /Stale/i });
    fireEvent.keyDown(staleButton, { key: "Enter" });
    expect(onSelectFile).not.toHaveBeenCalled();

    // Enter outside interactive controls opens the active row
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onSelectFile).toHaveBeenCalledTimes(1);
    expect(onSelectFile).toHaveBeenCalledWith("dotnet-api/Controllers/OrderController.cs");
  });
});
