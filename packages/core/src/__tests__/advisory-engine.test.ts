import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AdvisoryItemSchema,
  FileAnalysisRecordSchema,
  type SurvivingMutant,
  SymbolRecordSchema,
} from "@ata/shared";
import { describe, expect, it } from "vitest";
import {
  type AdvisoryEngineInput,
  rankAndAdviseFile,
  rankAndAdviseFiles,
} from "../advisory-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const expectedGapsPath = path.join(fixtureRoot, "EXPECTED_GAPS.json");

interface ExpectedGapEntry {
  id: string;
  ecosystem: "node-ts" | "dotnet";
  file: string;
  symbol: string;
  lineRange: { start: number; end: number };
  category: string;
  expectedInTopRisk: boolean;
  detectedBy?: string;
}

interface ExpectedGapsDoc {
  gaps: ExpectedGapEntry[];
  fullyCoveredControls: Array<{
    ecosystem: "node-ts" | "dotnet";
    file: string;
    symbol: string;
    expectedSymbolRisk: number;
  }>;
}

describe("advisory-engine", () => {
  it("keeps Risk Score strictly 0 for 100%-covered complex code with no surviving mutants", () => {
    const result = rankAndAdviseFile({
      relativePath: "src/complex-tested.ts",
      ecosystem: "node-ts",
      gitChurn90d: 42,
      changedLinesInDiff: [1, 2, 3],
      isCoverageStale: false,
      linkedTestFiles: ["src/complex-tested.test.ts"],
      lineCoveragePct: 100,
      branchCoveragePct: 100,
      executedLines: [1, 2, 3, 4, 5, 6, 7, 8],
      uncoveredLines: [],
      partialBranches: [],
      symbols: [
        {
          id: "complexCalc",
          name: "complexCalc",
          kind: "function",
          visibility: "public",
          isExported: true,
          startLine: 1,
          endLine: 30,
          cyclomaticComplexity: 14,
          coveredLines: 8,
          uncoveredLines: 0,
          totalLines: 8,
          coveredBranches: 16,
          uncoveredBranches: 0,
          totalBranches: 16,
          uncoveredErrorPaths: [],
          isZeroCoveragePublic: false,
          isAutoPropertyDto: false,
          survivingMutants: [],
        },
      ],
    });

    expect(() => FileAnalysisRecordSchema.parse(result)).not.toThrow();
    expect(result.riskScore).toBe(0);
    expect(result.symbols[0]?.riskScore).toBe(0);
    expect(result.advisories).toEqual([]);
    expect(result.topAdvisoryCategory).toBeUndefined();
  });

  it("emits Rule 1 (untested-error-path) with concrete hints for catch, .catch(), throw, and guard", () => {
    const result = rankAndAdviseFile({
      relativePath: "src/OrderService.cs",
      ecosystem: "dotnet",
      gitChurn90d: 5,
      lineCoveragePct: 70,
      branchCoveragePct: 80,
      executedLines: [10, 11, 12, 15],
      uncoveredLines: [20, 25, 30, 43],
      symbols: [
        {
          id: "OrderService.Execute",
          name: "OrderService.Execute",
          kind: "method",
          visibility: "public",
          isExported: true,
          startLine: 10,
          endLine: 46,
          cyclomaticComplexity: 5,
          coveredLines: [10, 11, 12, 15],
          uncoveredLines: [20, 25, 30, 43],
          coveredBranches: 4,
          uncoveredBranches: 1,
          totalBranches: 5,
          uncoveredErrorPaths: [
            {
              kind: "guard",
              startLine: 14,
              endLine: 16,
              expression: "if (!orderId) return",
            },
            {
              kind: "promise-catch",
              startLine: 20,
              endLine: 22,
              expression: ".catch((err) => warn(err))",
            },
            {
              kind: "throw",
              startLine: 30,
              endLine: 30,
              expression: "throw new ArgumentException()",
            },
            {
              kind: "catch",
              exceptionType: "InvalidOperationException",
              startLine: 43,
              endLine: 46,
              description: "catch (InvalidOperationException)",
            },
          ],
        },
      ],
    });

    const errorAdvisories = result.advisories.filter((a) => a.category === "untested-error-path");
    expect(errorAdvisories).toHaveLength(4);
    expect(errorAdvisories.every((a) => a.severity === "high")).toBe(true);

    const byLine = new Map(errorAdvisories.map((a) => [a.startLine, a]));
    expect(byLine.get(14)?.remediationHint).toContain("guard");
    expect(byLine.get(20)?.remediationHint).toContain(".catch(...)");
    expect(byLine.get(20)?.remediationHint).toContain("rejected promise");
    expect(byLine.get(30)?.remediationHint).toContain("throw");
    expect(byLine.get(43)?.remediationHint).toContain("catch (InvalidOperationException)");
    expect(byLine.get(43)?.remediationHint).toContain("mock/dependency");
  });

  it("emits Rule 2 (partial-branch) as medium outside diff and high when overlapping diff", () => {
    const result = rankAndAdviseFile({
      relativePath: "src/policy.ts",
      ecosystem: "node-ts",
      changedLinesInDiff: [11],
      lineCoveragePct: 100,
      branchCoveragePct: 50,
      executedLines: [10, 11, 12],
      uncoveredLines: [],
      partialBranches: [
        {
          id: "br-10",
          line: 10,
          kind: "nullish-coalescing",
          hits: [3, 0],
          coveredArms: 1,
          totalArms: 2,
          missedSummary: "Fallback right-hand side of '??' on line 10 never executed",
          isPartial: true,
        },
        {
          id: "br-11",
          line: 11,
          kind: "ternary",
          hits: [0, 3],
          coveredArms: 1,
          totalArms: 2,
          missedDescription: "True branch of ternary on line 11 never executed",
          isPartial: true,
        },
      ],
      symbols: [
        {
          id: "calc",
          name: "calc",
          kind: "function",
          visibility: "public",
          isExported: true,
          startLine: 9,
          endLine: 13,
          cyclomaticComplexity: 3,
          coveredLines: 3,
          uncoveredLines: 0,
          coveredBranches: 2,
          uncoveredBranches: 2,
          totalBranches: 4,
        },
      ],
    });

    const partialAdvisories = result.advisories.filter((a) => a.category === "partial-branch");
    expect(partialAdvisories).toHaveLength(2);

    const line10 = partialAdvisories.find((a) => a.startLine === 10);
    const line11 = partialAdvisories.find((a) => a.startLine === 11);

    expect(line10?.severity).toBe("medium");
    expect(line10?.message).toBe("Fallback right-hand side of '??' on line 10 never executed");

    expect(line11?.severity).toBe("high");
    expect(line11?.message).toContain("True branch of ternary on line 11 never executed");

    // Rule 4 also surfaces the partial branch overlapping changedLinesInDiff on line 11.
    const diffAdvisories = result.advisories.filter((a) => a.category === "uncovered-diff-line");
    expect(diffAdvisories).toHaveLength(1);
    expect(diffAdvisories[0]?.startLine).toBe(11);
    expect(diffAdvisories[0]?.severity).toBe("high");

    // Sorted high before medium.
    expect(result.advisories.map((a) => a.severity)).toEqual(["high", "high", "medium"]);
  });

  it("emits Rule 3 (zero-coverage-export) calling out missing test files and skips DTOs", () => {
    const noTests = rankAndAdviseFile({
      relativePath: "src/admin.ts",
      ecosystem: "node-ts",
      linkedTestFiles: [],
      lineCoveragePct: 0,
      branchCoveragePct: 0,
      executedLines: [],
      uncoveredLines: [5, 6, 7],
      symbols: [
        {
          id: "purgeRoute",
          name: "purgeRoute",
          kind: "endpoint",
          visibility: "public",
          isExported: true,
          isEndpoint: true,
          route: "DELETE /api/admin/purge",
          startLine: 4,
          endLine: 8,
          cyclomaticComplexity: 2,
          coveredLines: 0,
          uncoveredLines: 3,
          isZeroCoveragePublic: true,
        },
        {
          id: "privateHelper",
          name: "privateHelper",
          kind: "function",
          visibility: "private",
          isExported: false,
          startLine: 10,
          endLine: 14,
          cyclomaticComplexity: 1,
          coveredLines: 0,
          uncoveredLines: 2,
          isZeroCoveragePublic: false,
        },
      ],
    });

    const zeroExport = noTests.advisories.filter((a) => a.category === "zero-coverage-export");
    expect(zeroExport).toHaveLength(1);
    expect(zeroExport[0]?.severity).toBe("high");
    expect(zeroExport[0]?.message).toContain("No linked test files found");
    expect(zeroExport[0]?.remediationHint).toContain("No linked test files found");
    expect(zeroExport[0]?.title).toContain("DELETE /api/admin/purge");

    // Redundant inner guard/error-path and dead branch advisories inside a zero-coverage
    // export are suppressed so the developer sees one clear entry-point advisory.
    const zeroWithInnerGaps = rankAndAdviseFile({
      relativePath: "src/admin-guard.ts",
      ecosystem: "node-ts",
      linkedTestFiles: [],
      lineCoveragePct: 0,
      branchCoveragePct: 0,
      executedLines: [],
      uncoveredLines: [5, 6, 7, 8],
      symbols: [
        {
          id: "purgeAdmin",
          name: "purgeAdmin",
          kind: "endpoint",
          visibility: "public",
          isExported: true,
          isEndpoint: true,
          startLine: 4,
          endLine: 10,
          cyclomaticComplexity: 2,
          coveredLines: 0,
          uncoveredLines: 4,
          isZeroCoveragePublic: true,
          uncoveredErrorPaths: [
            { kind: "guard", startLine: 5, endLine: 7, expression: "if (!token) return" },
          ],
          partialBranches: [
            {
              id: "dead-br-5",
              line: 5,
              kind: "if",
              hits: [0, 0],
              coveredArms: 0,
              totalArms: 2,
              isPartial: true,
            },
          ],
        },
      ],
    });
    expect(zeroWithInnerGaps.advisories.map((a) => a.category)).toEqual(["zero-coverage-export"]);

    const withTests = rankAndAdviseFile({
      relativePath: "src/handler.ts",
      ecosystem: "node-ts",
      linkedTestFiles: ["src/handler.test.ts"],
      lineCoveragePct: 0,
      branchCoveragePct: 0,
      executedLines: [],
      uncoveredLines: [2, 3],
      symbols: [
        {
          id: "handle",
          name: "handle",
          kind: "function",
          visibility: "public",
          isExported: true,
          startLine: 1,
          endLine: 4,
          cyclomaticComplexity: 2,
          coveredLines: 0,
          uncoveredLines: 2,
          isZeroCoveragePublic: true,
        },
      ],
    });
    expect(withTests.advisories[0]?.message).toContain("src/handler.test.ts");
    expect(withTests.advisories[0]?.remediationHint).toContain("src/handler.test.ts");

    // Auto-property DTO record must be skipped with 0 risk and 0 advisories.
    const dtoFile = rankAndAdviseFile({
      relativePath: "Models/OrderDto.cs",
      ecosystem: "dotnet",
      isAutoPropertyDto: true,
      lineCoveragePct: 0,
      branchCoveragePct: 0,
      executedLines: [],
      uncoveredLines: [6, 7, 8],
      symbols: [
        {
          id: "DotNetApi.Models.OrderDto",
          name: "OrderDto",
          kind: "class",
          visibility: "public",
          isExported: true,
          startLine: 6,
          endLine: 10,
          cyclomaticComplexity: 1,
          coveredLines: 0,
          uncoveredLines: 3,
          isZeroCoveragePublic: true,
          isAutoPropertyDto: true,
        },
      ],
    });

    expect(dtoFile.riskScore).toBe(0);
    expect(dtoFile.advisories).toEqual([]);

    // Individual auto-property DTO symbol inside a mixed file must also be skipped.
    const dtoSymbolOnly = rankAndAdviseFile({
      relativePath: "Models/Mixed.cs",
      ecosystem: "dotnet",
      lineCoveragePct: 50,
      branchCoveragePct: 100,
      executedLines: [15],
      uncoveredLines: [5, 6],
      symbols: [
        {
          id: "Mixed.Dto",
          name: "Mixed.Dto",
          kind: "method",
          visibility: "public",
          isExported: true,
          startLine: 4,
          endLine: 7,
          cyclomaticComplexity: 1,
          coveredLines: 0,
          uncoveredLines: 2,
          isZeroCoveragePublic: true,
          isAutoPropertyDto: true,
        },
        {
          id: "Mixed.Compute",
          name: "Mixed.Compute",
          kind: "method",
          visibility: "public",
          isExported: true,
          startLine: 14,
          endLine: 16,
          cyclomaticComplexity: 1,
          coveredLines: 1,
          uncoveredLines: 0,
        },
      ],
    });
    expect(dtoSymbolOnly.riskScore).toBe(0);
    expect(dtoSymbolOnly.advisories).toEqual([]);
  });

  it("emits Rule 4 (uncovered-diff-line) grouping contiguous uncovered lines into ranges", () => {
    const result = rankAndAdviseFile({
      relativePath: "src/feature.ts",
      ecosystem: "node-ts",
      changedLinesInDiff: [10, 11, 12, 15, 18, 19, 25],
      lineCoveragePct: 50,
      branchCoveragePct: 100,
      executedLines: [15, 25],
      uncoveredLines: [10, 11, 12, 18, 19, 30],
      symbols: [
        {
          id: "runFeature",
          name: "runFeature",
          kind: "function",
          visibility: "public",
          isExported: true,
          startLine: 8,
          endLine: 32,
          cyclomaticComplexity: 3,
          coveredLines: 2,
          uncoveredLines: 6,
        },
      ],
    });

    const diffAdvisories = result.advisories.filter((a) => a.category === "uncovered-diff-line");
    expect(diffAdvisories).toHaveLength(2);
    expect(diffAdvisories[0]).toMatchObject({
      severity: "high",
      startLine: 10,
      endLine: 12,
      symbolName: "runFeature",
    });
    expect(diffAdvisories[1]).toMatchObject({
      severity: "high",
      startLine: 18,
      endLine: 19,
      symbolName: "runFeature",
    });
  });

  it("emits Rule 5 (surviving-mutant), elevates 100%-covered risk > 0, and ignores killed mutants", () => {
    const mutants: SurvivingMutant[] = [
      {
        id: "mut-eq-1",
        mutatorName: "EqualityOperator",
        status: "Survived",
        original: ">=",
        replacement: ">",
        startLine: 7,
        endLine: 7,
      },
      {
        id: "mut-killed-2",
        mutatorName: "BooleanLiteral",
        status: "Killed",
        original: "true",
        replacement: "false",
        startLine: 7,
        endLine: 7,
      },
      {
        id: "mut-timeout-3",
        mutatorName: "ConditionalExpression",
        status: "Timeout",
        startLine: 7,
        endLine: 7,
      },
    ];

    const result = rankAndAdviseFile({
      relativePath: "ts-app/src/eligibility.ts",
      ecosystem: "node-ts",
      lineCoveragePct: 100,
      branchCoveragePct: 100,
      executedLines: [7],
      uncoveredLines: [],
      survivingMutants: mutants,
      symbols: [
        {
          id: "isEligible",
          name: "isEligible",
          kind: "function",
          visibility: "public",
          isExported: true,
          startLine: 6,
          endLine: 8,
          cyclomaticComplexity: 1,
          coveredLines: 1,
          uncoveredLines: 0,
          survivingMutants: [mutants[0] as SurvivingMutant], // Duplicate on symbol to test dedup.
        },
      ],
    });

    const mutantAdvisories = result.advisories.filter((a) => a.category === "surviving-mutant");
    expect(mutantAdvisories).toHaveLength(1);
    expect(mutantAdvisories[0]?.severity).toBe("high");
    expect(mutantAdvisories[0]?.message).toContain("EqualityOperator");
    expect(mutantAdvisories[0]?.remediationHint).toContain("boundary");
    expect(result.survivingMutants).toHaveLength(1);
    expect(result.symbols[0]?.survivingMutants).toBe(1);
    // Risk rises from 0 to 1.5 * log2(2) * 1.0 * 1.25 = 1.875.
    expect(result.symbols[0]?.riskScore).toBe(1.875);
    expect(result.riskScore).toBe(1.875);
  });

  it("produces deterministic IDs, deduplicates overlaps, and tie-breaks ranking by path", () => {
    const sharedBranch = {
      id: "br-10",
      line: 10,
      column: 4,
      kind: "nullish-coalescing" as const,
      hits: [1, 0],
      coveredArms: 1,
      totalArms: 2,
      missedDescription: "Fallback never hit",
      isPartial: true,
    };
    const sharedErr = {
      kind: "catch" as const,
      startLine: 20,
      endLine: 22,
      expression: "catch (err)",
    };

    const fileB: AdvisoryEngineInput = {
      relativePath: "src/b.ts",
      ecosystem: "node-ts",
      lineCoveragePct: 80,
      branchCoveragePct: 50,
      executedLines: [10, 11],
      uncoveredLines: [20],
      partialBranches: [sharedBranch],
      uncoveredErrorPaths: [sharedErr],
      symbols: [
        {
          id: "fnB",
          name: "fnB",
          kind: "function",
          visibility: "public",
          isExported: true,
          startLine: 9,
          endLine: 23,
          cyclomaticComplexity: 2,
          coveredLines: 2,
          uncoveredLines: 1,
          coveredBranches: 1,
          uncoveredBranches: 1,
          totalBranches: 2,
          partialBranches: [sharedBranch],
          uncoveredErrorPaths: [sharedErr],
        },
      ],
    };

    const fileA: AdvisoryEngineInput = {
      ...fileB,
      relativePath: "src/a.ts",
    };

    const run1 = rankAndAdviseFiles([fileB, fileA]);
    const run2 = rankAndAdviseFiles([fileA, fileB]);

    // Tie-broken alphabetically by path.
    expect(run1.files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(run2.files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);

    // Deduplicated: exactly 1 error-path + 1 partial-branch per file.
    expect(run1.files[0]?.advisories).toHaveLength(2);
    expect(run1.files[0]?.advisories.map((a) => a.category)).toEqual([
      "untested-error-path",
      "partial-branch",
    ]);

    // Deterministic stable IDs across runs and input ordering.
    expect(run1.advisories.map((a) => a.id)).toEqual(run2.advisories.map((a) => a.id));
  });

  it("M2 gate: surfaces 100% of non-mutant EXPECTED_GAPS.json blind spots in top risk while controls score 0", () => {
    const expectedDoc = JSON.parse(readFileSync(expectedGapsPath, "utf8")) as ExpectedGapsDoc;

    // Exact reconciled shapes matching fixtures/polyglot-sample golden reports + T10/T11 AST outputs.
    const polyglotInputs: AdvisoryEngineInput[] = [
      {
        relativePath: "ts-app/src/payment-client.ts",
        ecosystem: "node-ts",
        gitChurn90d: 0,
        linkedTestFiles: ["ts-app/src/payment-client.test.ts"],
        lineCoveragePct: 60,
        branchCoveragePct: 33.33,
        executedLines: [12, 13, 16, 17, 18, 23],
        uncoveredLines: [20, 21, 25, 26],
        symbols: [
          {
            id: "processPayment",
            name: "processPayment",
            kind: "function",
            visibility: "public",
            isExported: true,
            startLine: 8,
            endLine: 28,
            parameters: ["amountCents", "gateway"],
            cyclomaticComplexity: 5,
            coveredLines: [12, 13, 16, 17, 18, 23],
            uncoveredLines: [20, 21, 25, 26],
            coveredBranches: 2,
            uncoveredBranches: 4,
            totalBranches: 6,
            isZeroCoveragePublic: false,
            uncoveredErrorPaths: [
              {
                kind: "promise-catch",
                startLine: 18,
                endLine: 22,
                bodyStartLine: 19,
                bodyEndLine: 21,
                expression: "gateway.notify(receiptId).catch(...)",
              },
              {
                kind: "catch",
                startLine: 24,
                endLine: 27,
                expression: "catch (error: unknown)",
              },
            ],
          },
        ],
      },
      {
        relativePath: "ts-app/src/discount-policy.ts",
        ecosystem: "node-ts",
        gitChurn90d: 0,
        linkedTestFiles: ["ts-app/src/discount-policy.test.ts"],
        lineCoveragePct: 100,
        branchCoveragePct: 50,
        executedLines: [10, 11, 12],
        uncoveredLines: [],
        partialBranches: [
          {
            id: "ts-discount-nullish",
            line: 10,
            column: 20,
            kind: "nullish-coalescing",
            expression: "input.memberDiscountRate ?? 0.05",
            hits: [2, 0],
            coveredArms: 1,
            totalArms: 2,
            missedDescription: "Fallback right-hand side of '??' on line 10 never executed",
            isPartial: true,
          },
          {
            id: "ts-discount-ternary",
            line: 11,
            column: 20,
            kind: "ternary",
            expression: "input.isVip ? 20 : 0",
            hits: [0, 2],
            coveredArms: 1,
            totalArms: 2,
            missedDescription: "True branch of ternary on line 11 never executed",
            isPartial: true,
          },
        ],
        symbols: [
          {
            id: "calculateDiscount",
            name: "calculateDiscount",
            kind: "function",
            visibility: "public",
            isExported: true,
            startLine: 9,
            endLine: 13,
            parameters: ["input"],
            cyclomaticComplexity: 3,
            coveredLines: [10, 11, 12],
            uncoveredLines: [],
            coveredBranches: 2,
            uncoveredBranches: 2,
            totalBranches: 4,
            isZeroCoveragePublic: false,
          },
        ],
      },
      {
        relativePath: "ts-app/src/admin-route.ts",
        ecosystem: "node-ts",
        gitChurn90d: 0,
        linkedTestFiles: [],
        lineCoveragePct: 0,
        branchCoveragePct: 0,
        executedLines: [],
        uncoveredLines: [3, 13, 14, 15, 16, 19, 20, 21, 22, 23, 26],
        symbols: [
          {
            id: "handlePurgeExpiredOrdersRoute",
            name: "handlePurgeExpiredOrdersRoute",
            kind: "endpoint",
            visibility: "public",
            isExported: true,
            isEndpoint: true,
            route: "/api/admin/orders/purge",
            startLine: 9,
            endLine: 27,
            parameters: ["req", "res"],
            cyclomaticComplexity: 5,
            coveredLines: [],
            uncoveredLines: [13, 14, 15, 16, 19, 20, 21, 22, 23, 26],
            coveredBranches: 0,
            uncoveredBranches: 8,
            totalBranches: 8,
            isZeroCoveragePublic: true,
          },
        ],
      },
      {
        relativePath: "ts-app/src/eligibility.ts",
        ecosystem: "node-ts",
        gitChurn90d: 0,
        linkedTestFiles: ["ts-app/src/eligibility.test.ts"],
        lineCoveragePct: 100,
        branchCoveragePct: 100,
        executedLines: [7],
        uncoveredLines: [],
        symbols: [
          {
            id: "isEligible",
            name: "isEligible",
            kind: "function",
            visibility: "public",
            isExported: true,
            startLine: 6,
            endLine: 8,
            parameters: ["age"],
            cyclomaticComplexity: 1,
            coveredLines: [7],
            uncoveredLines: [],
            coveredBranches: 0,
            uncoveredBranches: 0,
            totalBranches: 0,
            isZeroCoveragePublic: false,
          },
        ],
      },
      {
        relativePath: "ts-app/src/pricing-engine.ts",
        ecosystem: "node-ts",
        gitChurn90d: 0,
        linkedTestFiles: ["ts-app/src/pricing-engine.test.ts"],
        lineCoveragePct: 100,
        branchCoveragePct: 100,
        executedLines: [
          13, 14, 16, 17, 18, 20, 22, 23, 25, 26, 28, 29, 32, 33, 34, 38, 39, 40, 41, 42, 45, 46,
        ],
        uncoveredLines: [],
        symbols: [
          {
            id: "computeOrderTotal",
            name: "computeOrderTotal",
            kind: "function",
            visibility: "public",
            isExported: true,
            startLine: 8,
            endLine: 47,
            cyclomaticComplexity: 9,
            coveredLines: 22,
            uncoveredLines: 0,
            coveredBranches: 13,
            uncoveredBranches: 0,
            totalBranches: 13,
            isZeroCoveragePublic: false,
          },
        ],
      },
      {
        relativePath: "dotnet-api/src/DotNetApi/OrderProcessor.cs",
        ecosystem: "dotnet",
        gitChurn90d: 0,
        linkedTestFiles: ["dotnet-api/tests/DotNetApi.Tests/OrderProcessorTests.cs"],
        lineCoveragePct: 83.33,
        branchCoveragePct: 100,
        executedLines: [9, 24, 25, 26, 27, 30, 31, 34, 35, 36, 37, 38, 39, 41, 47],
        uncoveredLines: [43, 44, 45],
        symbols: [
          {
            id: "DotNetApi.OrderProcessor.ProcessAsync",
            name: "OrderProcessor.ProcessAsync",
            kind: "method",
            visibility: "public",
            isExported: true,
            startLine: 19,
            endLine: 47,
            cyclomaticComplexity: 4,
            coveredLines: 14,
            uncoveredLines: 3,
            coveredLineNumbers: [24, 25, 26, 27, 30, 31, 34, 35, 36, 37, 38, 39, 41, 47],
            uncoveredLineNumbers: [43, 44, 45],
            coveredBranches: 4,
            uncoveredBranches: 0,
            totalBranches: 4,
            isZeroCoveragePublic: false,
            isAutoPropertyDto: false,
            survivingMutants: 0,
            uncoveredErrorPaths: [
              {
                kind: "catch",
                exceptionType: "InvalidOperationException",
                startLine: 43,
                endLine: 46,
                description: "catch (InvalidOperationException)",
                uncoveredLines: [43, 44, 45],
              },
            ],
          },
        ],
      },
      {
        relativePath: "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
        ecosystem: "dotnet",
        gitChurn90d: 0,
        linkedTestFiles: ["dotnet-api/tests/DotNetApi.Tests/DiscountCalculatorTests.cs"],
        lineCoveragePct: 72.72,
        branchCoveragePct: 37.5,
        executedLines: [12, 13, 14, 15, 17, 20, 22, 23],
        uncoveredLines: [16, 18, 19],
        symbols: [
          {
            id: "DotNetApi.DiscountCalculator.CalculateDiscount",
            name: "DiscountCalculator.CalculateDiscount",
            kind: "method",
            visibility: "public",
            isExported: true,
            startLine: 11,
            endLine: 23,
            cyclomaticComplexity: 5,
            coveredLines: 8,
            uncoveredLines: 3,
            coveredLineNumbers: [12, 13, 14, 15, 17, 20, 22, 23],
            uncoveredLineNumbers: [16, 18, 19],
            coveredBranches: 3,
            uncoveredBranches: 5,
            totalBranches: 8,
            isZeroCoveragePublic: false,
            isAutoPropertyDto: false,
            survivingMutants: 0,
            partialBranches: [
              {
                id: "dotnet-discount-nullish",
                line: 13,
                endLine: 13,
                kind: "nullish-coalescing",
                expression: 'tier ?? "standard"',
                hits: [1, 0],
                coveredArms: 1,
                totalArms: 2,
                missedDescription:
                  "Fallback right-hand side of '??' on line 13 never executed (1/2 paths covered)",
                isPartial: true,
              },
              {
                id: "dotnet-discount-switch",
                line: 14,
                endLine: 20,
                kind: "switch",
                expression: "normalizedTier switch { ... }",
                hits: [1, 0, 0, 0, 1, 0],
                coveredArms: 2,
                totalArms: 6,
                missedDescription:
                  "Switch expression/statement on line 14 partially covered (2/6 paths covered); uncovered line(s): 16, 18, 19",
                isPartial: true,
              },
            ],
          },
        ],
      },
      {
        relativePath: "dotnet-api/src/DotNetApi/OrdersController.cs",
        ecosystem: "dotnet",
        gitChurn90d: 0,
        linkedTestFiles: [],
        lineCoveragePct: 0,
        branchCoveragePct: 0,
        executedLines: [],
        uncoveredLines: [17, 18, 19, 20, 23, 24, 25, 28, 29],
        symbols: [
          {
            id: "DotNetApi.OrdersController.ArchiveOrder",
            name: "OrdersController.ArchiveOrder",
            kind: "endpoint",
            visibility: "public",
            isExported: true,
            isEndpoint: true,
            route: "DELETE /api/orders/{orderId}",
            startLine: 14,
            endLine: 29,
            cyclomaticComplexity: 3,
            coveredLines: 0,
            uncoveredLines: 9,
            coveredBranches: 0,
            uncoveredBranches: 4,
            totalBranches: 4,
            isZeroCoveragePublic: true,
            isAutoPropertyDto: false,
            survivingMutants: 0,
          },
        ],
      },
      {
        relativePath: "dotnet-api/src/DotNetApi/EligibilityService.cs",
        ecosystem: "dotnet",
        gitChurn90d: 0,
        linkedTestFiles: ["dotnet-api/tests/DotNetApi.Tests/EligibilityServiceTests.cs"],
        lineCoveragePct: 100,
        branchCoveragePct: 100,
        executedLines: [11, 12, 13],
        uncoveredLines: [],
        symbols: [
          {
            id: "DotNetApi.EligibilityService.IsEligible",
            name: "EligibilityService.IsEligible",
            kind: "method",
            visibility: "public",
            isExported: true,
            startLine: 10,
            endLine: 13,
            cyclomaticComplexity: 1,
            coveredLines: 3,
            uncoveredLines: 0,
            coveredBranches: 0,
            uncoveredBranches: 0,
            totalBranches: 0,
            isZeroCoveragePublic: false,
            isAutoPropertyDto: false,
            survivingMutants: 0,
          },
        ],
      },
      {
        relativePath: "dotnet-api/src/DotNetApi/PricingEngine.cs",
        ecosystem: "dotnet",
        gitChurn90d: 0,
        linkedTestFiles: ["dotnet-api/tests/DotNetApi.Tests/PricingEngineTests.cs"],
        lineCoveragePct: 100,
        branchCoveragePct: 100,
        executedLines: [
          3, 13, 14, 15, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27, 28, 29, 30, 31, 32, 34, 35, 36, 37,
          38, 39, 40, 41, 42, 44, 45, 46,
        ],
        uncoveredLines: [],
        symbols: [
          {
            id: "DotNetApi.PricingEngine.ComputeOrderTotal",
            name: "PricingEngine.ComputeOrderTotal",
            kind: "method",
            visibility: "public",
            isExported: true,
            startLine: 12,
            endLine: 46,
            cyclomaticComplexity: 10,
            coveredLines: 30,
            uncoveredLines: 0,
            coveredBranches: 16,
            uncoveredBranches: 0,
            totalBranches: 16,
            isZeroCoveragePublic: false,
            isAutoPropertyDto: false,
            survivingMutants: 0,
          },
        ],
      },
      {
        relativePath: "dotnet-api/src/DotNetApi/Models/OrderDto.cs",
        ecosystem: "dotnet",
        isAutoPropertyDto: true,
        lineCoveragePct: 0,
        branchCoveragePct: 100,
        executedLines: [],
        uncoveredLines: [6, 7, 8, 9, 10],
        symbols: [
          {
            id: "DotNetApi.Models.OrderDto",
            name: "OrderDto",
            kind: "class",
            visibility: "public",
            isExported: true,
            startLine: 6,
            endLine: 10,
            cyclomaticComplexity: 1,
            coveredLines: 0,
            uncoveredLines: 5,
            isZeroCoveragePublic: true,
            isAutoPropertyDto: true,
          },
        ],
      },
    ];

    const engineResult = rankAndAdviseFiles(polyglotInputs);
    const byPath = new Map(engineResult.files.map((f) => [f.path, f]));

    // Every emitted file, symbol, and advisory strictly conforms to @ata/shared schemas.
    for (const file of engineResult.files) {
      expect(() => FileAnalysisRecordSchema.parse(file)).not.toThrow();
      for (const sym of file.symbols) {
        expect(() => SymbolRecordSchema.parse(sym)).not.toThrow();
      }
      for (const adv of file.advisories) {
        expect(() => AdvisoryItemSchema.parse(adv)).not.toThrow();
      }
    }

    // All 100%-covered controls (and mutant-only eligibility files + DTO) strictly score 0.
    const zeroRiskPaths = [
      ...expectedDoc.fullyCoveredControls.map((c) => c.file),
      "ts-app/src/eligibility.ts",
      "dotnet-api/src/DotNetApi/EligibilityService.cs",
      "dotnet-api/src/DotNetApi/Models/OrderDto.cs",
    ];
    for (const zeroPath of zeroRiskPaths) {
      const file = byPath.get(zeroPath);
      expect(file, `Expected ${zeroPath}`).toBeDefined();
      expect(file?.riskScore).toBe(0);
      expect(file?.advisories).toEqual([]);
    }

    // Every non-mutant seeded gap in EXPECTED_GAPS.json is surfaced with matching category & line range.
    const deterministicGaps = expectedDoc.gaps.filter((g) => g.detectedBy !== "mutation-testing");
    expect(deterministicGaps).toHaveLength(9);

    for (const gap of deterministicGaps) {
      const file = byPath.get(gap.file);
      expect(file, `Missing file for gap ${gap.id}`).toBeDefined();
      expect(file?.riskScore ?? 0).toBeGreaterThan(0);

      const expectedCategory = gap.category === "untested-branch" ? "partial-branch" : gap.category;
      const matchingAdvisory = file?.advisories.find(
        (adv) =>
          adv.category === expectedCategory &&
          adv.symbolName === gap.symbol &&
          adv.startLine <= gap.lineRange.end &&
          adv.endLine >= gap.lineRange.start,
      );
      expect(
        matchingAdvisory,
        `Gap ${gap.id} (${gap.file}:${gap.lineRange.start}-${gap.lineRange.end}, ${expectedCategory}) not surfaced`,
      ).toBeDefined();
    }

    // Per-ecosystem: 100% of seeded gap files rank in the top 5 (actually top 3!) for each ecosystem.
    for (const eco of ["node-ts", "dotnet"] as const) {
      const top5EcoPaths = new Set(
        engineResult.files
          .filter((f) => f.ecosystem === eco)
          .slice(0, 5)
          .map((f) => f.path),
      );
      const ecoGapFiles = new Set(
        deterministicGaps.filter((g) => g.ecosystem === eco).map((g) => g.file),
      );
      for (const gapFile of ecoGapFiles) {
        expect(top5EcoPaths.has(gapFile), `${gapFile} should be in top 5 for ${eco}`).toBe(true);
      }
    }

    // Combined polyglot ranking: all 6 non-mutant seeded gap files strictly outrank every 0-risk control.
    const top6Paths = new Set(engineResult.files.slice(0, 6).map((f) => f.path));
    for (const gap of deterministicGaps) {
      expect(top6Paths.has(gap.file)).toBe(true);
    }
    expect(engineResult.files[0]?.path).toBe("ts-app/src/admin-route.ts");
    expect(engineResult.files[0]?.riskScore).toBeGreaterThan(
      engineResult.files[engineResult.files.length - 1]?.riskScore ?? 0,
    );
  });
});
