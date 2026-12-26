import type { RiskBreakdown, SymbolVisibility } from "./schema.js";

export interface SymbolRiskInput {
  uncoveredLines: number;
  uncoveredBranches: number;
  survivingMutants?: number;
  cyclomaticComplexity: number;
  commits90d: number;
  inCurrentDiff: boolean;
  visibility: SymbolVisibility;
  isZeroCoveragePublic?: boolean;
}

export interface SymbolRiskResult {
  riskScore: number;
  riskBreakdown: RiskBreakdown;
}

function round4(value: number): number {
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

/**
 * Computes the symbol-first, log-damped Risk Score defined in Section 5.1 of the design doc.
 *
 * If a symbol has 0 uncovered lines, 0 uncovered branches, and 0 surviving mutants,
 * its risk score is strictly 0 so thoroughly tested complex code never pollutes triage.
 */
export function computeSymbolRisk(input: SymbolRiskInput): SymbolRiskResult {
  const uncoveredLines = Math.max(0, input.uncoveredLines);
  const uncoveredBranches = Math.max(0, input.uncoveredBranches);
  const survivingMutants = Math.max(0, input.survivingMutants ?? 0);
  const cyclomaticComplexity = Math.max(0, input.cyclomaticComplexity);
  const commits90d = Math.max(0, input.commits90d);
  const isZeroCoveragePublic = input.isZeroCoveragePublic ?? false;

  const complexityFactor = Math.log2(1 + cyclomaticComplexity);
  const churnWeight = 1.0 + Math.log(1 + commits90d) + (input.inCurrentDiff ? 0.75 : 0);
  const visibilityWeight = input.visibility === "public" ? 1.25 : 1.0;

  if (uncoveredLines === 0 && uncoveredBranches === 0 && survivingMutants === 0) {
    return {
      riskScore: 0,
      riskBreakdown: {
        gapFactor: 0,
        complexityFactor: round4(complexityFactor),
        churnWeight: round4(churnWeight),
        visibilityWeight,
        uncoveredLines: 0,
        uncoveredBranches: 0,
        survivingMutants: 0,
        isZeroCoveragePublic: false,
        cyclomaticComplexity,
        commits90d,
        inCurrentDiff: input.inCurrentDiff,
      },
    };
  }

  const gapFactor =
    uncoveredBranches +
    0.5 * (uncoveredLines > 0 ? 1 : 0) +
    2.0 * (isZeroCoveragePublic ? 1 : 0) +
    1.5 * survivingMutants;

  const rawRisk = gapFactor * complexityFactor * churnWeight * visibilityWeight;

  return {
    riskScore: round4(rawRisk),
    riskBreakdown: {
      gapFactor: round4(gapFactor),
      complexityFactor: round4(complexityFactor),
      churnWeight: round4(churnWeight),
      visibilityWeight,
      uncoveredLines,
      uncoveredBranches,
      survivingMutants,
      isZeroCoveragePublic,
      cyclomaticComplexity,
      commits90d,
      inCurrentDiff: input.inCurrentDiff,
    },
  };
}

/**
 * Rolls up symbol risk scores to a file-level Risk Score:
 *   FileRisk(f) = max(scores) + 0.25 * sum(rest)
 */
export function computeFileRisk(symbolScores: readonly number[]): number {
  if (symbolScores.length === 0) {
    return 0;
  }

  let maxScore = 0;
  let totalSum = 0;

  for (const rawScore of symbolScores) {
    const score = Math.max(0, rawScore);
    if (score > maxScore) {
      maxScore = score;
    }
    totalSum += score;
  }

  if (maxScore === 0) {
    return 0;
  }

  const restSum = totalSum - maxScore;
  return round4(maxScore + 0.25 * restSum);
}
