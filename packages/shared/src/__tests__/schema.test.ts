import { describe, expect, it } from "vitest";
import {
  AdvisoryCategorySchema,
  AdvisoryItemSchema,
  AdvisorySeveritySchema,
  BranchKindSchema,
  BranchSpanSchema,
  CoverageReportInfoSchema,
  DirectoryListingSchema,
  EcosystemSchema,
  FileAnalysisRecordSchema,
  MutantStatusSchema,
  RiskBreakdownSchema,
  SurvivingMutantSchema,
  SymbolKindSchema,
  SymbolRecordSchema,
  SymbolVisibilitySchema,
  TestingSetupGapCategorySchema,
  TestingSetupGapSchema,
  TestingSetupGapSeveritySchema,
  WorkspaceAnalysisSchema,
  WorkspaceSummarySchema,
} from "../schema.js";

function createValidSymbol() {
  return {
    id: "ts:src/orders.ts:submitOrder",
    name: "submitOrder",
    kind: "function" as const,
    visibility: "public" as const,
    isExported: true,
    isEndpoint: true,
    startLine: 12,
    endLine: 48,
    parameters: ["order", "ctx"],
    cyclomaticComplexity: 6,
    coveredLines: 20,
    uncoveredLines: 8,
    totalLines: 28,
    coveredBranches: 4,
    uncoveredBranches: 2,
    totalBranches: 6,
    survivingMutants: 1,
    riskScore: 14.25,
    riskBreakdown: {
      gapFactor: 4,
      complexityFactor: 2.8074,
      churnWeight: 2.4431,
      visibilityWeight: 1.25,
      uncoveredLines: 8,
      uncoveredBranches: 2,
      survivingMutants: 1,
      isZeroCoveragePublic: false,
      cyclomaticComplexity: 6,
      commits90d: 4,
      inCurrentDiff: true,
    },
    route: "POST /api/orders",
  };
}

function createValidFile(ecosystem: "node-ts" | "dotnet" = "node-ts") {
  return {
    path: ecosystem === "node-ts" ? "src/orders.ts" : "Services/OrderService.cs",
    ecosystem,
    sourceRebasedFrom: "/app/src/orders.ts",
    commits90d: 4,
    inCurrentDiff: true,
    changedLinesInDiff: [18, 19, 20],
    isCoverageStale: false,
    coverageReportPath:
      ecosystem === "node-ts" ? "coverage/coverage-final.json" : "coverage/coverage.cobertura.xml",
    sourceMtimeMs: 1700000000000,
    reportMtimeMs: 1700000010000,
    coveredLines: [12, 13, 14, 15],
    uncoveredLines: [18, 19, 20],
    lineHits: { "12": 5, "13": 5, "18": 0 },
    totalLines: 7,
    lineCoveragePct: 57.14,
    totalBranches: 2,
    coveredBranches: 1,
    branchCoveragePct: 50,
    branches: [
      {
        id: "b1",
        line: 18,
        column: 8,
        endLine: 18,
        endColumn: 26,
        kind: "nullish-coalescing" as const,
        expression: "input.note ?? 'default'",
        hits: [4, 0],
        branchIndex: 0,
        coveredArms: 1,
        totalArms: 2,
        missedDescription: "fallback branch never executed",
        isPartial: true,
      },
    ],
    symbols: [createValidSymbol()],
    linkedTestFiles: ["src/orders.test.ts"],
    survivingMutants: [
      {
        id: "m1",
        mutatorName: "EqualityOperator",
        status: "Survived" as const,
        original: ">=",
        replacement: ">",
        description: "Boundary mutation survived line coverage",
        startLine: 25,
        startColumn: 10,
        endLine: 25,
        endColumn: 12,
        symbolId: "ts:src/orders.ts:submitOrder",
        symbolName: "submitOrder",
      },
    ],
    advisories: [
      {
        id: "adv-1",
        filePath: "src/orders.ts",
        symbolId: "ts:src/orders.ts:submitOrder",
        symbolName: "submitOrder",
        category: "untested-error-path" as const,
        severity: "high" as const,
        title: "Untested catch block",
        message: "Error handler on line 40 was never executed.",
        remediationHint: "Add a test mocking a rejected persistence call.",
        startLine: 40,
        endLine: 44,
        snippet: "catch (err) { return handle(err); }",
        linkedTestFiles: ["src/orders.test.ts"],
        riskContribution: 6.5,
      },
    ],
    riskScore: 14.25,
    topAdvisoryCategory: "untested-error-path" as const,
    excluded: false,
  };
}

function createValidWorkspaceAnalysis() {
  return {
    workspacePath: "/repo/polyglot-sample",
    workspaceName: "polyglot-sample",
    analyzedAt: "2026-12-26T09:50:00.000Z",
    isGitRepo: true,
    gitBranch: "main",
    ecosystems: ["node-ts" as const, "dotnet" as const],
    reports: [
      {
        format: "istanbul-json" as const,
        ecosystem: "node-ts" as const,
        path: "coverage/coverage-final.json",
        generatedAt: "2026-12-26T09:49:00.000Z",
        rebasedFrom: "/workspace",
        isStale: false,
        fileCount: 5,
      },
      {
        format: "cobertura-xml" as const,
        ecosystem: "dotnet" as const,
        path: "coverage/coverage.cobertura.xml",
      },
    ],
    summary: {
      totalFiles: 2,
      excludedFiles: 1,
      staleFileCount: 0,
      diffFileCount: 2,
      totalLines: 14,
      coveredLines: 8,
      lineCoveragePct: 57.14,
      totalBranches: 4,
      coveredBranches: 2,
      branchCoveragePct: 50,
      highRiskSymbolCount: 2,
      untestedErrorPathCount: 2,
      zeroCoverageExportCount: 0,
      survivingMutantCount: 2,
      totalAdvisories: 2,
      ecosystems: ["node-ts" as const, "dotnet" as const],
    },
    files: [createValidFile("node-ts"), createValidFile("dotnet")],
  };
}

describe("@ata/shared schemas", () => {
  it("parses valid enum values", () => {
    expect(EcosystemSchema.parse("node-ts")).toBe("node-ts");
    expect(EcosystemSchema.parse("dotnet")).toBe("dotnet");
    expect(AdvisoryCategorySchema.parse("partial-branch")).toBe("partial-branch");
    expect(AdvisoryCategorySchema.parse("surviving-mutant")).toBe("surviving-mutant");
    expect(AdvisorySeveritySchema.parse("critical")).toBe("critical");
    expect(BranchKindSchema.parse("optional-chaining")).toBe("optional-chaining");
    expect(SymbolKindSchema.parse("route-handler")).toBe("route-handler");
    expect(SymbolVisibilitySchema.parse("public")).toBe("public");
    expect(MutantStatusSchema.parse("Survived")).toBe("Survived");
  });

  it("rejects invalid enum values", () => {
    expect(() => EcosystemSchema.parse("python")).toThrow();
    expect(() => AdvisoryCategorySchema.parse("unknown-gap")).toThrow();
    expect(() => AdvisorySeveritySchema.parse("blocker")).toThrow();
    expect(() => BranchKindSchema.parse("goto")).toThrow();
    expect(() => SymbolVisibilitySchema.parse("protected")).toThrow();
    expect(() => MutantStatusSchema.parse("Dead")).toThrow();
  });

  it("parses a full polyglot WorkspaceAnalysis and applies defaults", () => {
    const parsed = WorkspaceAnalysisSchema.parse(createValidWorkspaceAnalysis());

    expect(parsed.schemaVersion).toBe("1.0.0");
    expect(parsed.warnings).toEqual([]);
    expect(parsed.testingSetupGaps).toEqual([]);
    expect(parsed.ecosystems).toEqual(["node-ts", "dotnet"]);
    expect(parsed.reports[1]?.isStale).toBe(false);
    expect(parsed.reports[1]?.fileCount).toBe(0);
    expect(parsed.files[0]?.isCoverageStale).toBe(false);
    expect(parsed.files[0]?.changedLinesInDiff).toEqual([18, 19, 20]);
    expect(parsed.files[0]?.linkedTestFiles).toEqual(["src/orders.test.ts"]);
    expect(parsed.files[0]?.survivingMutants).toHaveLength(1);
    expect(parsed.files[0]?.symbols[0]?.riskBreakdown.gapFactor).toBe(4);
  });

  it("parses minimal RiskBreakdown and full RiskBreakdown", () => {
    const minimal = RiskBreakdownSchema.parse({
      gapFactor: 0,
      complexityFactor: 2,
      churnWeight: 1,
      visibilityWeight: 1.25,
    });
    expect(minimal.gapFactor).toBe(0);
    expect(minimal.uncoveredLines).toBeUndefined();
  });

  it("applies default arrays/flags on SymbolRecord, AdvisoryItem, FileAnalysisRecord, and CoverageReportInfo", () => {
    const symbol = SymbolRecordSchema.parse({
      id: "s1",
      name: "helper",
      kind: "function",
      visibility: "private",
      isExported: false,
      startLine: 1,
      endLine: 10,
      cyclomaticComplexity: 1,
      coveredLines: 5,
      uncoveredLines: 0,
      totalLines: 5,
      coveredBranches: 0,
      uncoveredBranches: 0,
      totalBranches: 0,
      riskScore: 0,
      riskBreakdown: {
        gapFactor: 0,
        complexityFactor: 1,
        churnWeight: 1,
        visibilityWeight: 1,
      },
    });
    expect(symbol.isEndpoint).toBe(false);
    expect(symbol.parameters).toEqual([]);
    expect(symbol.survivingMutants).toBe(0);

    const advisory = AdvisoryItemSchema.parse({
      id: "a1",
      filePath: "src/a.ts",
      category: "zero-coverage-export",
      severity: "high",
      title: "Zero coverage",
      message: "Exported function has no tests",
      remediationHint: "Add unit test",
      startLine: 1,
      endLine: 10,
    });
    expect(advisory.linkedTestFiles).toEqual([]);

    const report = CoverageReportInfoSchema.parse({
      format: "lcov",
      ecosystem: "node-ts",
      path: "coverage/lcov.info",
    });
    expect(report.isStale).toBe(false);
    expect(report.fileCount).toBe(0);

    const file = FileAnalysisRecordSchema.parse({
      path: "src/a.ts",
      ecosystem: "node-ts",
      commits90d: 0,
      inCurrentDiff: false,
      isCoverageStale: true,
      coveredLines: [],
      uncoveredLines: [1, 2],
      totalLines: 2,
      lineCoveragePct: 0,
      totalBranches: 0,
      coveredBranches: 0,
      branchCoveragePct: 100,
      branches: [],
      symbols: [],
      linkedTestFiles: [],
      advisories: [],
      riskScore: 0,
    });
    expect(file.changedLinesInDiff).toEqual([]);
    expect(file.survivingMutants).toEqual([]);
    expect(file.excluded).toBe(false);
  });

  it("rejects invalid bounds and missing fields", () => {
    expect(() =>
      BranchSpanSchema.parse({
        id: "b1",
        line: 0,
        kind: "if",
        hits: [1, 0],
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
      }),
    ).toThrow();

    expect(() =>
      SurvivingMutantSchema.parse({
        id: "m1",
        mutatorName: "Equality",
        status: "Survived",
        startLine: -1,
        endLine: 2,
      }),
    ).toThrow();

    expect(() =>
      WorkspaceSummarySchema.parse({
        totalFiles: 1,
        excludedFiles: 0,
        staleFileCount: 0,
        diffFileCount: 0,
        totalLines: 10,
        coveredLines: 10,
        lineCoveragePct: 101,
        totalBranches: 0,
        coveredBranches: 0,
        branchCoveragePct: 0,
        highRiskSymbolCount: 0,
        untestedErrorPathCount: 0,
        zeroCoverageExportCount: 0,
        survivingMutantCount: 0,
        totalAdvisories: 0,
        ecosystems: ["node-ts"],
      }),
    ).toThrow();

    expect(() =>
      FileAnalysisRecordSchema.parse({
        ...createValidFile(),
        branchCoveragePct: -5,
      }),
    ).toThrow();

    expect(() =>
      WorkspaceAnalysisSchema.parse({
        ...createValidWorkspaceAnalysis(),
        schemaVersion: "2.0.0",
      }),
    ).toThrow();
  });

  it("validates DirectoryListing payloads", () => {
    const valid = DirectoryListingSchema.parse({
      currentPath: "/Users/dev/repos",
      parentPath: "/Users/dev",
      entries: [
        {
          name: "AppTestingAdvisor",
          path: "/Users/dev/repos/AppTestingAdvisor",
          isDirectory: true,
          isGitRepo: true,
          detectedEcosystems: ["node-ts", "dotnet"],
        },
      ],
    });
    expect(valid.entries).toHaveLength(1);

    const rootListing = DirectoryListingSchema.parse({
      currentPath: "/",
      parentPath: null,
      entries: [],
    });
    expect(rootListing.parentPath).toBeNull();

    expect(() =>
      DirectoryListingSchema.parse({
        currentPath: "",
        parentPath: null,
        entries: [],
      }),
    ).toThrow();
  });

  it("validates TestingSetupGap schemas and preserves them on WorkspaceAnalysis", () => {
    expect(TestingSetupGapSeveritySchema.parse("high")).toBe("high");
    expect(TestingSetupGapCategorySchema.parse("missing-dotnet-test-project")).toBe(
      "missing-dotnet-test-project",
    );
    expect(() => TestingSetupGapSeveritySchema.parse("critical")).toThrow();
    expect(() => TestingSetupGapCategorySchema.parse("unknown-gap")).toThrow();

    const gap = TestingSetupGapSchema.parse({
      id: "placeholder-test-script:.",
      projectPath: ".",
      projectName: "my-app",
      ecosystem: "node-ts",
      category: "placeholder-test-script",
      severity: "high",
      title: "Placeholder test script",
      message: 'The "test" script exits with a placeholder error.',
      remediationHint: "Configure a real test runner script in package.json.",
    });
    expect(gap.ecosystem).toBe("node-ts");

    const parsed = WorkspaceAnalysisSchema.parse({
      ...createValidWorkspaceAnalysis(),
      testingSetupGaps: [gap],
    });
    expect(parsed.testingSetupGaps).toEqual([gap]);

    const ciGap = TestingSetupGapSchema.parse({
      id: "missing-ci-test-step:.github/workflows",
      projectPath: ".github/workflows",
      projectName: "GitHub Actions CI",
      category: "missing-ci-test-step",
      severity: "low",
      title: "Missing CI test step",
      message: "No workflow runs automated tests.",
      remediationHint: "Add a test step to CI.",
    });
    expect(ciGap.ecosystem).toBeUndefined();
  });
});
