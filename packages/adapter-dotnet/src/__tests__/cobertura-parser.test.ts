import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BranchSpanSchema } from "@ata/shared";
import { describe, expect, it } from "vitest";
import { parseCoberturaXml } from "../cobertura-parser.js";
import { toBranchSpans } from "../coverage-math.js";

const FIXTURE_DIR = resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");
const COBERTURA_PATH = resolve(FIXTURE_DIR, "golden-reports/coverage.cobertura.xml");
const EXPECTED_GAPS_PATH = resolve(FIXTURE_DIR, "EXPECTED_GAPS.json");

const DOTNET_WORKSPACE_FILES = [
  "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
  "dotnet-api/src/DotNetApi/EligibilityService.cs",
  "dotnet-api/src/DotNetApi/OrderProcessor.cs",
  "dotnet-api/src/DotNetApi/OrdersController.cs",
  "dotnet-api/src/DotNetApi/PricingEngine.cs",
  "dotnet-api/src/DotNetApi/Sample.Designer.cs",
  "dotnet-api/src/DotNetApi/Models/OrderDto.cs",
  "dotnet-api/src/DotNetApi/Migrations/Init.cs",
];

describe("parseCoberturaXml", () => {
  it("matches EXPECTED_GAPS.json baseline metrics 1:1 on golden coverage.cobertura.xml", () => {
    const xml = readFileSync(COBERTURA_PATH, "utf8");
    const expected = JSON.parse(readFileSync(EXPECTED_GAPS_PATH, "utf8")) as {
      reports: {
        dotnet: {
          baselineMetrics: {
            linesPct: number;
            branchesPct: number;
            linesCovered: number;
            linesValid: number;
            branchesCovered: number;
            branchesValid: number;
          };
        };
      };
    };

    const report = parseCoberturaXml(xml, {
      workspaceFiles: DOTNET_WORKSPACE_FILES,
      reportPath: "golden-reports/coverage.cobertura.xml",
    });

    const metrics = expected.reports.dotnet.baselineMetrics;
    expect(report.format).toBe("cobertura-xml");
    expect(report.ecosystem).toBe("dotnet");
    expect(report.unmatchedFiles).toEqual([]);
    expect(report.coveredLines).toBe(metrics.linesCovered);
    expect(report.totalLines).toBe(metrics.linesValid);
    expect(report.lineCoveragePct).toBe(metrics.linesPct);
    expect(report.coveredBranches).toBe(metrics.branchesCovered);
    expect(report.totalBranches).toBe(metrics.branchesValid);
    expect(report.branchCoveragePct).toBe(metrics.branchesPct);
    expect(report.files.every((f) => f.isRebased)).toBe(true);
    expect(report.generatedAt).toBeDefined();
  });

  it("demangles OrderProcessor state-machine and display class into OrderProcessor.ProcessAsync", () => {
    const xml = readFileSync(COBERTURA_PATH, "utf8");
    const report = parseCoberturaXml(xml, { workspaceFiles: DOTNET_WORKSPACE_FILES });

    const file = report.files.find((f) => f.path === "dotnet-api/src/DotNetApi/OrderProcessor.cs");
    expect(file).toBeDefined();
    expect(file?.methods.map((m) => m.displayName)).toEqual([
      "OrderProcessingResult.get_Ok",
      "OrderProcessor.ProcessAsync",
    ]);

    const processAsync = file?.methods.find((m) => m.displayName === "OrderProcessor.ProcessAsync");
    expect(processAsync).toBeDefined();
    expect(processAsync?.isDemangled).toBe(true);
    expect(processAsync?.originalEntries).toEqual([
      "DotNetApi.OrderProcessor/<>c__DisplayClass0_0::<ProcessAsync>b__0",
      "DotNetApi.OrderProcessor/<ProcessAsync>d__0::MoveNext",
    ]);
    expect(processAsync?.lineHits[31]).toBe(4);
    expect(processAsync?.uncoveredLines).toEqual([43, 44, 45]);
    expect(processAsync?.coveredLines).toHaveLength(14);
    expect(processAsync?.totalLines).toBe(17);
    expect(processAsync?.coveredBranches).toBe(4);
    expect(processAsync?.totalBranches).toBe(4);
  });

  it("reports exact partial branch ratios and uncovered lines for DiscountCalculator.cs", () => {
    const xml = readFileSync(COBERTURA_PATH, "utf8");
    const report = parseCoberturaXml(xml, { workspaceFiles: DOTNET_WORKSPACE_FILES });

    const file = report.files.find(
      (f) => f.path === "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
    );
    expect(file).toBeDefined();
    expect(file?.lineCoveragePct).toBe(72.72);
    expect(file?.branchCoveragePct).toBe(37.5);
    expect(file?.uncoveredLines).toEqual([16, 18, 19]);

    const line13 = file?.branches.find((b) => b.line === 13);
    expect(line13).toMatchObject({
      line: 13,
      coveredArms: 1,
      totalArms: 2,
      conditionCoveragePct: 50,
      isPartial: true,
    });

    const line14 = file?.branches.find((b) => b.line === 14);
    expect(line14).toMatchObject({
      line: 14,
      coveredArms: 2,
      totalArms: 6,
      conditionCoveragePct: 33.33,
      isPartial: true,
    });

    const spans = toBranchSpans(file?.branches ?? []);
    expect(spans).toHaveLength(2);
    for (const span of spans) {
      expect(() => BranchSpanSchema.parse(span)).not.toThrow();
    }
  });

  it("handles missing-branches, class-only lines, XML comments/entities, and unmatched files", () => {
    const synthetic = `<?xml version="1.0" encoding="utf-8"?>
<!-- Synthetic Cobertura XML report -->
<coverage version="1.9" timestamp="1700000000">
  <sources>
    <source>/ci/workspace/src/</source>
  </sources>
  <packages>
    <package name="Sample">
      <classes>
        <class name="Sample.Foo/&lt;RunAsync&gt;d__0" filename="Foo.cs" complexity="3">
          <lines>
            <line number="10" hits="2" branch="true" condition-coverage="50% (1/2)" missing-branches="14,16" />
            <line number="12" hits="0" branch="false" />
          </lines>
        </class>
        <class name="Sample.Ghost" filename="Unknown/Ghost.cs">
          <lines>
            <line number="1" hits="1" branch="false" />
          </lines>
        </class>
      </classes>
    </package>
  </packages>
</coverage>`;

    const report = parseCoberturaXml(synthetic, {
      workspaceFiles: ["src/Foo.cs"],
    });

    expect(report.unmatchedFiles).toEqual(["Unknown/Ghost.cs"]);
    const foo = report.files.find((f) => f.path === "src/Foo.cs");
    expect(foo).toBeDefined();
    expect(foo?.isRebased).toBe(true);
    expect(foo?.methods[0]?.displayName).toBe("Foo.RunAsync");
    expect(foo?.branches[0]?.missingBranches).toEqual([14, 16]);
    expect(toBranchSpans(foo?.branches ?? [])[0]?.missedDescription).toContain("14, 16");
  });

  it("throws on empty or malformed Cobertura XML", () => {
    expect(() => parseCoberturaXml("")).toThrow(/empty/i);
    expect(() => parseCoberturaXml("<not-coverage />")).toThrow(/coverage/i);
  });
});
