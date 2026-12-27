import {
  type FileAnalysisRecord,
  type WorkspaceAnalysis,
  WorkspaceAnalysisSchema,
} from "@ata/shared";
import { describe, expect, it } from "vitest";
import {
  buildTargetedAgentPrompt,
  detectTestFrameworkHint,
  formatMarkdownChecklist,
  formatWorkspaceJson,
} from "../exporters.js";

function makeBaseFile(overrides: Partial<FileAnalysisRecord> = {}): FileAnalysisRecord {
  return {
    path: "ts-app/src/discount-policy.ts",
    ecosystem: "node-ts",
    commits90d: 4,
    inCurrentDiff: false,
    changedLinesInDiff: [],
    isCoverageStale: false,
    coveredLines: [10, 11, 12],
    uncoveredLines: [],
    totalLines: 3,
    lineCoveragePct: 100,
    totalBranches: 4,
    coveredBranches: 2,
    branchCoveragePct: 50,
    branches: [
      {
        id: "b1",
        line: 10,
        kind: "nullish-coalescing",
        expression: "input.memberDiscountRate ?? 0.05",
        hits: [2, 0],
        coveredArms: 1,
        totalArms: 2,
        missedDescription: "Fallback right-hand side of '??' never executed",
        isPartial: true,
      },
      {
        id: "b2",
        line: 11,
        kind: "ternary",
        expression: "input.isVip ? 20 : 0",
        hits: [0, 2],
        coveredArms: 1,
        totalArms: 2,
        missedDescription: "True branch of ternary never executed",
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
        isEndpoint: false,
        startLine: 9,
        endLine: 13,
        parameters: ["input"],
        cyclomaticComplexity: 3,
        coveredLines: 3,
        uncoveredLines: 0,
        totalLines: 3,
        coveredBranches: 2,
        uncoveredBranches: 2,
        totalBranches: 4,
        survivingMutants: 0,
        riskScore: 8.5,
        riskBreakdown: {
          gapFactor: 2,
          complexityFactor: 2,
          churnWeight: 1.7,
          visibilityWeight: 1.25,
        },
      },
    ],
    linkedTestFiles: ["ts-app/tests/discount-policy.test.ts"],
    survivingMutants: [],
    advisories: [
      {
        id: "adv-1",
        filePath: "ts-app/src/discount-policy.ts",
        symbolId: "calculateDiscount",
        symbolName: "calculateDiscount",
        category: "partial-branch",
        severity: "medium",
        title: "Partial ?? branch in calculateDiscount",
        message: "Fallback right-hand side of '??' never executed",
        remediationHint: "Add a test where memberDiscountRate is undefined/null.",
        startLine: 10,
        endLine: 10,
        linkedTestFiles: ["ts-app/tests/discount-policy.test.ts"],
      },
    ],
    riskScore: 8.5,
    topAdvisoryCategory: "partial-branch",
    excluded: false,
    ...overrides,
  };
}

function makeWorkspaceAnalysis(files: FileAnalysisRecord[]): WorkspaceAnalysis {
  return WorkspaceAnalysisSchema.parse({
    schemaVersion: "1.0.0",
    workspacePath: "/repo/sample",
    workspaceName: "sample",
    analyzedAt: "2026-12-26T10:00:00.000Z",
    isGitRepo: true,
    gitBranch: "feat/exporters",
    ecosystems: ["dotnet", "node-ts"],
    reports: [],
    summary: {
      totalFiles: files.length,
      excludedFiles: 2,
      staleFileCount: files.filter((f) => f.isCoverageStale).length,
      diffFileCount: files.filter((f) => f.inCurrentDiff).length,
      totalLines: 30,
      coveredLines: 20,
      lineCoveragePct: 66.7,
      totalBranches: 10,
      coveredBranches: 5,
      branchCoveragePct: 50,
      highRiskSymbolCount: 1,
      untestedErrorPathCount: 1,
      zeroCoverageExportCount: 0,
      survivingMutantCount: 0,
      totalAdvisories: files.reduce((sum, f) => sum + f.advisories.length, 0),
      ecosystems: ["dotnet", "node-ts"],
    },
    files,
    warnings: [],
    testingSetupGaps: [],
  });
}

describe("exporters", () => {
  it("formats Markdown checklist grouped by file ordered by riskScore desc", () => {
    const lowRiskTs = makeBaseFile({
      path: "ts-app/src/discount-policy.ts",
      riskScore: 8.5,
    });
    const highRiskDotnet = makeBaseFile({
      path: "dotnet-api/OrderProcessor.cs",
      ecosystem: "dotnet",
      riskScore: 32.25,
      inCurrentDiff: true,
      isCoverageStale: true,
      lineCoveragePct: 75,
      branchCoveragePct: 60,
      advisories: [
        {
          id: "adv-cs",
          filePath: "dotnet-api/OrderProcessor.cs",
          category: "untested-error-path",
          severity: "high",
          title: "Untested catch (InvalidOperationException)",
          message: "Catch block never executed.",
          remediationHint: "Mock ReserveInventoryAsync to throw InvalidOperationException.",
          startLine: 43,
          endLine: 46,
          linkedTestFiles: ["dotnet-api/OrderProcessorTests.cs"],
        },
      ],
    });
    const cleanFile = makeBaseFile({
      path: "ts-app/src/pricing-engine.ts",
      riskScore: 0,
      advisories: [],
      lineCoveragePct: 100,
      branchCoveragePct: 100,
    });

    const analysis = makeWorkspaceAnalysis([lowRiskTs, cleanFile, highRiskDotnet]);
    const markdown = formatMarkdownChecklist(analysis);

    expect(markdown).toContain("# AppTestingAdvisor Review Checklist");
    expect(markdown).toContain("Workspace: **sample** | Branch: `feat/exporters`");
    expect(markdown).toContain("`.NET`");
    expect(markdown).toContain("`Node/TS`");
    expect(markdown).toContain("`Diff`");
    expect(markdown).toContain("`Stale coverage`");
    expect(markdown).toContain(
      "- [ ] **[HIGH]** `L43-L46` (`untested-error-path`) — Untested catch (InvalidOperationException)",
    );
    expect(markdown).toContain(
      "  - Hint: Mock ReserveInventoryAsync to throw InvalidOperationException.",
    );
    expect(markdown).toContain(
      "- [ ] **[MEDIUM]** `L10` (`partial-branch`) — Partial ?? branch in calculateDiscount",
    );
    expect(markdown).toContain("_1 clean file with 0 open advisories omitted._");

    // Ordered by riskScore descending.
    expect(markdown.indexOf("dotnet-api/OrderProcessor.cs")).toBeLessThan(
      markdown.indexOf("ts-app/src/discount-policy.ts"),
    );

    // diffOnly filter includes only files in the current diff.
    const diffMarkdown = formatMarkdownChecklist(analysis, { diffOnly: true });
    expect(diffMarkdown).toContain("Scope: **Git diff only**");
    expect(diffMarkdown).toContain("dotnet-api/OrderProcessor.cs");
    expect(diffMarkdown).not.toContain("ts-app/src/discount-policy.ts");

    // Single clean file emits an explicit clean message.
    const cleanOnly = formatMarkdownChecklist(analysis, {
      filePath: "ts-app/src/pricing-engine.ts",
    });
    expect(cleanOnly).toContain("_No testing gaps detected in the selected scope._");
  });

  it("detects Vitest, Jest, xUnit, and NUnit test framework hints", () => {
    expect(
      detectTestFrameworkHint("node-ts", [
        { path: "a.test.ts", content: 'import { describe, it, expect } from "vitest";' },
      ]),
    ).toBe("Vitest");
    expect(
      detectTestFrameworkHint("node-ts", [
        { path: "a.test.ts", content: "const fn = jest.fn(); expect(fn).toHaveBeenCalled();" },
      ]),
    ).toBe("Jest");
    expect(
      detectTestFrameworkHint("dotnet", [
        { path: "ATests.cs", content: "[Fact]\npublic void Works() { Assert.True(true); }" },
      ]),
    ).toBe("xUnit");
    expect(
      detectTestFrameworkHint("dotnet", [
        { path: "ATests.cs", content: "using NUnit.Framework;\n[Test]\npublic void Works() {}" },
      ]),
    ).toBe("NUnit");
    expect(detectTestFrameworkHint("node-ts")).toBe("Vitest / Jest");
    expect(detectTestFrameworkHint("dotnet")).toBe("xUnit / NUnit");
  });

  it("builds a compact agent prompt with source excerpt, partial branches, surviving mutants, and test conventions", () => {
    const file = makeBaseFile({
      survivingMutants: [
        {
          id: "mut-1",
          mutatorName: "EqualityOperator",
          status: "Survived",
          original: ">=",
          replacement: ">",
          description: "Boundary check survived at age 18",
          startLine: 11,
          endLine: 11,
          symbolId: "calculateDiscount",
        },
        {
          id: "mut-killed",
          mutatorName: "BooleanLiteral",
          status: "Killed",
          original: "true",
          replacement: "false",
          startLine: 11,
          endLine: 11,
        },
      ],
    });

    const source = [
      "import type { DiscountInput } from './types.js';",
      "",
      "// header",
      "// ...",
      "// ...",
      "// ...",
      "// ...",
      "// ...",
      "export function calculateDiscount(input: DiscountInput): number {",
      "  const baseRate = input.memberDiscountRate ?? 0.05;",
      "  const tierBonus = input.isVip ? 20 : 0;",
      "  return input.subtotal * baseRate + tierBonus;",
      "}",
    ].join("\n");

    const prompt = buildTargetedAgentPrompt(file, source, {
      symbolId: "calculateDiscount",
      linkedTestSnippets: [
        {
          path: "ts-app/tests/discount-policy.test.ts",
          content:
            'import { describe, expect, it } from "vitest";\nit("works", () => { expect(1).toBe(1); });',
        },
        {
          path: "ts-app/tests/discount-integration.test.ts",
          content: 'import { it } from "vitest";\nit("integrates", () => {});',
        },
        {
          path: "ts-app/tests/should-be-ignored-third.test.ts",
          content: "should not appear",
        },
      ],
    });

    expect(Buffer.byteLength(prompt, "utf8")).toBeLessThan(4096);
    expect(prompt).toContain("Framework: **Vitest**");
    expect(prompt).toContain("calculateDiscount");
    expect(prompt).toContain("input.memberDiscountRate ?? 0.05");
    expect(prompt).toContain("Partial ?? branch in calculateDiscount");
    expect(prompt).toContain("Partial branch `L11` (ternary, 1/2 arms hit)");
    expect(prompt).toContain("Surviving mutant `L11` (EqualityOperator) `>=` -> `>`");
    expect(prompt).not.toContain("BooleanLiteral");
    expect(prompt).toContain("ts-app/tests/discount-policy.test.ts");
    expect(prompt).toContain("ts-app/tests/discount-integration.test.ts");
    expect(prompt).not.toContain("should-be-ignored-third.test.ts");
  });

  it("enforces the <4 KB budget even with very large source files and test snippets", () => {
    const hugeLine = "const payload = { alpha: 1, beta: 2, gamma: 3, delta: 4, epsilon: 5 };";
    const hugeSource = Array.from({ length: 120 }, (_, i) => `// L${i + 1}\n${hugeLine}`).join(
      "\n",
    );
    const hugeTest = Array.from(
      { length: 80 },
      () => 'it("case", () => expect(true).toBe(true));',
    ).join("\n");

    const baseFile = makeBaseFile();
    const baseSymbol = baseFile.symbols[0];
    if (!baseSymbol) {
      throw new Error("Expected base symbol in test fixture");
    }

    const file = makeBaseFile({
      symbols: [
        {
          ...baseSymbol,
          startLine: 1,
          endLine: 200,
        },
      ],
      advisories: Array.from({ length: 15 }, (_, idx) => ({
        id: `adv-${idx}`,
        filePath: "ts-app/src/discount-policy.ts",
        category: "partial-branch" as const,
        severity: "high" as const,
        title: `Partial branch #${idx} with a fairly descriptive title for testing budget`,
        message: "Alternate arm never executed in test suite.",
        remediationHint: "Add a focused unit test exercising the alternate branch condition.",
        startLine: idx + 1,
        endLine: idx + 1,
        linkedTestFiles: [],
      })),
    });

    const prompt = buildTargetedAgentPrompt(file, hugeSource, {
      linkedTestSnippets: [
        { path: "a.test.ts", content: `import { it } from "vitest";\n${hugeTest}` },
        { path: "b.test.ts", content: `import { it } from "vitest";\n${hugeTest}` },
      ],
    });

    expect(Buffer.byteLength(prompt, "utf8")).toBeLessThanOrEqual(3800);
    expect(prompt).toContain("Framework: **Vitest**");
    expect(prompt).toContain("## Task");
  });

  it("serializes WorkspaceAnalysis as stable formatted JSON", () => {
    const analysis = makeWorkspaceAnalysis([makeBaseFile()]);
    const json = formatWorkspaceJson(analysis);

    expect(json.endsWith("\n")).toBe(true);
    expect(json).toContain('\n  "schemaVersion": "1.0.0"');
    expect(WorkspaceAnalysisSchema.parse(JSON.parse(json))).toEqual(analysis);
  });

  it("renders Testing Setup Gaps section in Markdown both with files and when files are empty", () => {
    const gap = {
      id: "placeholder-test-script:.",
      projectPath: ".",
      projectName: "sample",
      ecosystem: "node-ts" as const,
      category: "placeholder-test-script" as const,
      severity: "high" as const,
      title: "Placeholder test script",
      message: 'Project "sample" has a placeholder "test" script.',
      remediationHint: "Configure vitest in package.json.",
    };

    const withFiles = {
      ...makeWorkspaceAnalysis([makeBaseFile()]),
      testingSetupGaps: [gap],
    };
    const mdWithFiles = formatMarkdownChecklist(withFiles);
    expect(mdWithFiles).toContain("## Testing Setup Gaps");
    expect(mdWithFiles).toContain("**[HIGH]** `.` (`Node/TS`) — Placeholder test script");
    expect(mdWithFiles).toContain("Hint: Configure vitest in package.json.");

    const withoutFiles = {
      ...makeWorkspaceAnalysis([]),
      testingSetupGaps: [gap],
    };
    const mdEmpty = formatMarkdownChecklist(withoutFiles);
    expect(mdEmpty).toContain("## Testing Setup Gaps");
    expect(mdEmpty).toContain("Placeholder test script");
    expect(mdEmpty).toContain("_No matching files found for the selected checklist scope._");
  });
});
