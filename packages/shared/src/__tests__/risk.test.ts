import { describe, expect, it } from "vitest";
import { computeFileRisk, computeSymbolRisk } from "../risk.js";

describe("computeSymbolRisk", () => {
  it("returns strictly 0 risk for 100%-covered high-complexity symbols", () => {
    const result = computeSymbolRisk({
      uncoveredLines: 0,
      uncoveredBranches: 0,
      survivingMutants: 0,
      cyclomaticComplexity: 18,
      commits90d: 40,
      inCurrentDiff: true,
      visibility: "public",
      isZeroCoveragePublic: true,
    });

    expect(result.riskScore).toBe(0);
    expect(result.riskBreakdown.gapFactor).toBe(0);
    expect(result.riskBreakdown.isZeroCoveragePublic).toBe(false);
    expect(result.riskBreakdown.complexityFactor).toBeCloseTo(Math.log2(19), 4);
    expect(result.riskBreakdown.churnWeight).toBeCloseTo(1 + Math.log(41) + 0.75, 4);
    expect(result.riskBreakdown.visibilityWeight).toBe(1.25);
  });

  it("keeps zero-churn legacy blind spots visible with churnWeight = 1.0", () => {
    const result = computeSymbolRisk({
      uncoveredLines: 3,
      uncoveredBranches: 1,
      cyclomaticComplexity: 3,
      commits90d: 0,
      inCurrentDiff: false,
      visibility: "private",
    });

    expect(result.riskBreakdown.gapFactor).toBe(1.5);
    expect(result.riskBreakdown.complexityFactor).toBe(2);
    expect(result.riskBreakdown.churnWeight).toBe(1);
    expect(result.riskBreakdown.visibilityWeight).toBe(1);
    expect(result.riskScore).toBe(3);
  });

  it("adds 0.5 gapFactor for uncovered lines without uncovered branches", () => {
    const result = computeSymbolRisk({
      uncoveredLines: 10,
      uncoveredBranches: 0,
      cyclomaticComplexity: 3,
      commits90d: 0,
      inCurrentDiff: false,
      visibility: "private",
    });

    expect(result.riskBreakdown.gapFactor).toBe(0.5);
    expect(result.riskScore).toBe(1);
  });

  it("applies +2.0 gap boost and 1.25 visibility weight for zero-coverage public entry points", () => {
    const result = computeSymbolRisk({
      uncoveredLines: 5,
      uncoveredBranches: 2,
      cyclomaticComplexity: 3,
      commits90d: 0,
      inCurrentDiff: false,
      visibility: "public",
      isZeroCoveragePublic: true,
    });

    // gapFactor = 2 + 0.5 + 2.0 = 4.5, complexity = log2(4) = 2, churn = 1, visibility = 1.25
    expect(result.riskBreakdown.gapFactor).toBe(4.5);
    expect(result.riskBreakdown.visibilityWeight).toBe(1.25);
    expect(result.riskScore).toBe(11.25);
  });

  it("boosts score by +1.5 per surviving mutant even with 100% line/branch coverage", () => {
    const result = computeSymbolRisk({
      uncoveredLines: 0,
      uncoveredBranches: 0,
      survivingMutants: 2,
      cyclomaticComplexity: 3,
      commits90d: 0,
      inCurrentDiff: false,
      visibility: "public",
    });

    // gapFactor = 0 + 0 + 0 + 3.0 = 3.0, complexity = 2, churn = 1, visibility = 1.25
    expect(result.riskBreakdown.gapFactor).toBe(3);
    expect(result.riskScore).toBe(7.5);
  });

  it("adds 0.75 diff boost to churnWeight and log-damps high commit counts", () => {
    const baseline = computeSymbolRisk({
      uncoveredLines: 1,
      uncoveredBranches: 1,
      cyclomaticComplexity: 7,
      commits90d: 10,
      inCurrentDiff: false,
      visibility: "internal",
    });

    const inDiff = computeSymbolRisk({
      uncoveredLines: 1,
      uncoveredBranches: 1,
      cyclomaticComplexity: 7,
      commits90d: 10,
      inCurrentDiff: true,
      visibility: "internal",
    });

    expect(baseline.riskBreakdown.churnWeight).toBeCloseTo(1 + Math.log(11), 4);
    expect(inDiff.riskBreakdown.churnWeight).toBeCloseTo(1 + Math.log(11) + 0.75, 4);
    expect(inDiff.riskScore).toBeGreaterThan(baseline.riskScore);
  });

  it("weights public symbols 1.25x higher than private and internal symbols", () => {
    const baseInput = {
      uncoveredLines: 2,
      uncoveredBranches: 2,
      cyclomaticComplexity: 3,
      commits90d: 5,
      inCurrentDiff: false,
    };

    const priv = computeSymbolRisk({ ...baseInput, visibility: "private" });
    const internal = computeSymbolRisk({ ...baseInput, visibility: "internal" });
    const pub = computeSymbolRisk({ ...baseInput, visibility: "public" });

    expect(internal.riskScore).toBe(priv.riskScore);
    expect(pub.riskScore).toBeCloseTo(priv.riskScore * 1.25, 3);
  });

  it("clamps negative numeric inputs to 0", () => {
    const result = computeSymbolRisk({
      uncoveredLines: -2,
      uncoveredBranches: -1,
      survivingMutants: -3,
      cyclomaticComplexity: -5,
      commits90d: -10,
      inCurrentDiff: false,
      visibility: "private",
    });

    expect(result.riskScore).toBe(0);
    expect(result.riskBreakdown.gapFactor).toBe(0);
    expect(result.riskBreakdown.complexityFactor).toBe(0);
    expect(result.riskBreakdown.churnWeight).toBe(1);
  });
});

describe("computeFileRisk", () => {
  it("returns 0 for empty or all-zero symbol scores", () => {
    expect(computeFileRisk([])).toBe(0);
    expect(computeFileRisk([0, 0, 0])).toBe(0);
  });

  it("returns the exact symbol score when there is one symbol", () => {
    expect(computeFileRisk([12.3456])).toBe(12.3456);
  });

  it("computes max + 0.25 * sum(rest) independent of order", () => {
    const scoresA = [4, 20, 8, 0];
    const scoresB = [0, 8, 4, 20];

    // 20 + 0.25 * (4 + 8 + 0) = 23
    expect(computeFileRisk(scoresA)).toBe(23);
    expect(computeFileRisk(scoresB)).toBe(23);
  });

  it("ranks a focused high-risk symbol above many tiny gaps", () => {
    const focused = computeFileRisk([15]);
    const noisy = computeFileRisk([2, 2, 2, 2, 2, 2, 2, 2, 2]); // 2 + 0.25 * 16 = 6
    expect(focused).toBeGreaterThan(noisy);
  });

  it("clamps negative scores defensively", () => {
    expect(computeFileRisk([-5, 10, 4])).toBe(11);
  });
});
