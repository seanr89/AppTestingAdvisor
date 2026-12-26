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
    symbols: [],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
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
    symbols: [],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
    riskScore: 22.8,
    excluded: false,
  },
];

describe("filterPriorityQueueRows", () => {
  it("filters by ecosystem, search query, and staleOnly flag", () => {
    expect(
      filterPriorityQueueRows(SAMPLE_FILES, { ecosystem: "node-ts", search: "" }),
    ).toHaveLength(1);
    expect(
      filterPriorityQueueRows(SAMPLE_FILES, { ecosystem: "all", search: "controller" }),
    ).toHaveLength(1);
    expect(
      filterPriorityQueueRows(SAMPLE_FILES, { ecosystem: "all", search: "", staleOnly: true }),
    ).toHaveLength(1);
  });
});

describe("PriorityQueue component", () => {
  it("sorts by riskScore descending by default, supports filtering, and selects rows", () => {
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
    expect(bodyRows).toHaveLength(2);
    expect(within(bodyRows[0] as HTMLElement).getByText("OrderController.cs")).toBeTruthy();
    expect(within(bodyRows[0] as HTMLElement).getByText("Stale")).toBeTruthy();
    expect(within(bodyRows[1] as HTMLElement).getByText("pricing.ts")).toBeTruthy();
    expect(within(bodyRows[1] as HTMLElement).getByText("Diff")).toBeTruthy();

    // Filter by Node/TS pill
    fireEvent.click(screen.getByRole("button", { name: /Node\/TS/i }));
    const filteredRows = screen.getAllByRole("row").slice(1);
    expect(filteredRows).toHaveLength(1);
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
});
