import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { aggregateDotNetReports, parseAndAggregateDotNetReports } from "../coverage-aggregator.js";
import { parseCoverletJson } from "../coverlet-json-parser.js";

const FIXTURE_DIR = resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");
const COVERLET_JSON_PATH = resolve(FIXTURE_DIR, "golden-reports/coverage.json");
const COBERTURA_PATH = resolve(FIXTURE_DIR, "golden-reports/coverage.cobertura.xml");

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

describe("aggregateDotNetReports", () => {
  it("deduplicates overlapping files across multiple .sln test projects without double-counting", () => {
    const unitProjectReport = parseCoverletJson(
      {
        "Core.dll": {
          "/repo/src/Core/DiscountCalculator.cs": {
            "Core.DiscountCalculator": {
              "System.Decimal Core.DiscountCalculator::Calculate(System.String)": {
                Lines: { "10": 2, "11": 1, "12": 0, "13": 0 },
                Branches: [
                  { Line: 11, Offset: 10, Path: 0, Ordinal: 0, Hits: 1 },
                  { Line: 11, Offset: 10, Path: 1, Ordinal: 1, Hits: 0 },
                ],
              },
            },
          },
        },
      },
      { workspaceFiles: ["src/Core/DiscountCalculator.cs", "src/Api/HealthController.cs"] },
    );

    const integrationProjectReport = parseCoverletJson(
      {
        "Core.dll": {
          "/repo/src/Core/DiscountCalculator.cs": {
            "Core.DiscountCalculator": {
              "System.Decimal Core.DiscountCalculator::Calculate(System.String)": {
                Lines: { "10": 5, "11": 0, "12": 1, "13": 0 },
                Branches: [
                  { Line: 11, Offset: 10, Path: 0, Ordinal: 0, Hits: 0 },
                  { Line: 11, Offset: 10, Path: 1, Ordinal: 1, Hits: 3 },
                ],
              },
            },
          },
        },
        "Api.dll": {
          "/repo/src/Api/HealthController.cs": {
            "Api.HealthController": {
              "System.Boolean Api.HealthController::Get()": {
                Lines: { "8": 1 },
                Branches: [],
              },
            },
          },
        },
      },
      { workspaceFiles: ["src/Core/DiscountCalculator.cs", "src/Api/HealthController.cs"] },
    );

    const mergedMax = aggregateDotNetReports([unitProjectReport, integrationProjectReport]);
    expect(mergedMax.files).toHaveLength(2);
    // 4 lines in DiscountCalculator.cs (NOT 8!) + 1 line in HealthController.cs = 5 valid lines
    expect(mergedMax.totalLines).toBe(5);
    expect(mergedMax.coveredLines).toBe(4);
    expect(mergedMax.totalBranches).toBe(2);
    expect(mergedMax.coveredBranches).toBe(2);

    const discountMax = mergedMax.files.find((f) => f.path === "src/Core/DiscountCalculator.cs");
    expect(discountMax?.lineHits).toEqual({ 10: 5, 11: 1, 12: 1, 13: 0 });
    expect(discountMax?.branches[0]?.hits).toEqual([1, 3]);

    const mergedSum = aggregateDotNetReports([unitProjectReport, integrationProjectReport], {
      mergeStrategy: "sum",
    });
    const discountSum = mergedSum.files.find((f) => f.path === "src/Core/DiscountCalculator.cs");
    expect(discountSum?.lineHits).toEqual({ 10: 7, 11: 1, 12: 1, 13: 0 });
    expect(mergedSum.totalLines).toBe(5);
    expect(mergedSum.totalBranches).toBe(2);
  });

  it("merges golden Cobertura XML and Coverlet JSON reports without inflating totals", () => {
    const xml = readFileSync(COBERTURA_PATH, "utf8");
    const json = readFileSync(COVERLET_JSON_PATH, "utf8");

    const aggregated = parseAndAggregateDotNetReports(
      [
        { content: xml, reportPath: "TestResults/unit/coverage.cobertura.xml" },
        { content: json, reportPath: "TestResults/integration/coverage.json" },
      ],
      { workspaceFiles: DOTNET_WORKSPACE_FILES },
      { reportPath: "aggregated" },
    );

    expect(aggregated.reportPath).toBe("aggregated");
    expect(aggregated.totalLines).toBe(95);
    expect(aggregated.coveredLines).toBe(57);
    expect(aggregated.lineCoveragePct).toBe(60);
    expect(aggregated.totalBranches).toBe(34);
    expect(aggregated.coveredBranches).toBe(23);
    expect(aggregated.branchCoveragePct).toBe(67.64);

    // Exact per-path Coverlet hits preserved on DiscountCalculator line 13
    const discount = aggregated.files.find(
      (f) => f.path === "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
    );
    expect(discount?.branches.find((b) => b.line === 13)?.hits).toEqual([0, 1]);
  });
});
