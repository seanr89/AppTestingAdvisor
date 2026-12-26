import type { AdvisoryItem, FileAnalysisRecord, SymbolRecord } from "@ata/shared";
import { describe, expect, it } from "vitest";
import {
  computeRiskBreakdownProduct,
  formatLineRange,
  formatRiskFactor,
  getFileMaxComplexity,
  getHighestRiskSymbol,
  getTopAdvisoryCategory,
  groupAdvisoriesByCategory,
} from "./risk";

function makeSymbol(overrides: Partial<SymbolRecord> = {}): SymbolRecord {
  return {
    id: "sym-1",
    name: "chargeCard",
    kind: "function",
    visibility: "public",
    isExported: true,
    isEndpoint: false,
    startLine: 10,
    endLine: 40,
    parameters: ["amount"],
    cyclomaticComplexity: 5,
    coveredLines: 8,
    uncoveredLines: 4,
    totalLines: 12,
    coveredBranches: 2,
    uncoveredBranches: 2,
    totalBranches: 4,
    survivingMutants: 0,
    riskScore: 14.5,
    riskBreakdown: {
      gapFactor: 2.5,
      complexityFactor: 2.58,
      churnWeight: 1.8,
      visibilityWeight: 1.25,
    },
    ...overrides,
  };
}

function makeAdvisory(overrides: Partial<AdvisoryItem> = {}): AdvisoryItem {
  return {
    id: "adv-1",
    filePath: "src/payment-client.ts",
    category: "partial-branch",
    severity: "medium",
    title: "Partial branch on retry check",
    message: "Only true arm covered",
    remediationHint: "Add a test covering the false arm.",
    startLine: 20,
    endLine: 22,
    linkedTestFiles: [],
    ...overrides,
  };
}

function makeFile(overrides: Partial<FileAnalysisRecord> = {}): FileAnalysisRecord {
  return {
    path: "src/payment-client.ts",
    ecosystem: "node-ts",
    commits90d: 6,
    inCurrentDiff: false,
    changedLinesInDiff: [],
    isCoverageStale: false,
    coveredLines: [1, 2],
    uncoveredLines: [3],
    totalLines: 3,
    lineCoveragePct: 66.7,
    totalBranches: 2,
    coveredBranches: 1,
    branchCoveragePct: 50,
    branches: [],
    symbols: [],
    linkedTestFiles: [],
    survivingMutants: [],
    advisories: [],
    riskScore: 0,
    excluded: false,
    ...overrides,
  };
}

describe("risk helpers", () => {
  it("formats risk factors and line ranges accurately", () => {
    expect(formatRiskFactor(2.5)).toBe("2.50");
    expect(formatRiskFactor(1.256)).toBe("1.26");
    expect(formatRiskFactor(Number.NaN)).toBe("0.00");

    expect(formatLineRange(14, 14)).toBe("L14");
    expect(formatLineRange(14, 21)).toBe("L14–21");
  });

  it("picks the highest-risk symbol and computes max cyclomatic complexity", () => {
    const low = makeSymbol({ id: "low", name: "helper", cyclomaticComplexity: 9, riskScore: 4.1 });
    const high = makeSymbol({
      id: "high",
      name: "process",
      cyclomaticComplexity: 7,
      riskScore: 18.4,
    });
    const file = makeFile({ symbols: [low, high] });

    expect(getHighestRiskSymbol(file.symbols)?.id).toBe("high");
    expect(getHighestRiskSymbol([])).toBeNull();
    expect(getFileMaxComplexity(file)).toBe(9);
    expect(getFileMaxComplexity(makeFile({ symbols: [] }))).toBeNull();
  });

  it("computes the exact product of risk breakdown factors", () => {
    const product = computeRiskBreakdownProduct({
      gapFactor: 2.5,
      complexityFactor: 2.0,
      churnWeight: 1.5,
      visibilityWeight: 1.25,
    });
    expect(product).toBeCloseTo(9.375, 5);
  });

  it("resolves topAdvisoryCategory preferring explicit field then severity/priority fallback", () => {
    const explicit = makeFile({
      topAdvisoryCategory: "surviving-mutant",
      advisories: [makeAdvisory({ category: "partial-branch", severity: "low" })],
    });
    expect(getTopAdvisoryCategory(explicit)).toBe("surviving-mutant");

    const fallback = makeFile({
      advisories: [
        makeAdvisory({ id: "a1", category: "partial-branch", severity: "medium" }),
        makeAdvisory({ id: "a2", category: "untested-error-path", severity: "high" }),
      ],
    });
    expect(getTopAdvisoryCategory(fallback)).toBe("untested-error-path");
    expect(getTopAdvisoryCategory(makeFile())).toBeNull();
  });

  it("groups advisories in priority category order sorted by severity then line", () => {
    const groups = groupAdvisoriesByCategory([
      makeAdvisory({ id: "p2", category: "partial-branch", severity: "low", startLine: 40 }),
      makeAdvisory({ id: "e1", category: "untested-error-path", severity: "high", startLine: 25 }),
      makeAdvisory({ id: "p1", category: "partial-branch", severity: "medium", startLine: 15 }),
      makeAdvisory({ id: "m1", category: "surviving-mutant", severity: "critical", startLine: 8 }),
      makeAdvisory({ id: "z1", category: "zero-coverage-export", severity: "high", startLine: 12 }),
      makeAdvisory({
        id: "d1",
        category: "uncovered-diff-line",
        severity: "medium",
        startLine: 30,
      }),
    ]);

    expect(groups.map((g) => g.meta.category)).toEqual([
      "surviving-mutant",
      "untested-error-path",
      "zero-coverage-export",
      "uncovered-diff-line",
      "partial-branch",
    ]);
    expect(groups[4]?.items.map((i) => i.id)).toEqual(["p1", "p2"]);
  });
});
