import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCoberturaXml } from "../cobertura-parser.js";
import { parseCoverletJson } from "../coverlet-json-parser.js";

const FIXTURE_DIR = resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");
const COVERLET_JSON_PATH = resolve(FIXTURE_DIR, "golden-reports/coverage.json");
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

describe("parseCoverletJson", () => {
  it("matches EXPECTED_GAPS.json and Cobertura XML parity 1:1 on golden coverage.json", () => {
    const json = readFileSync(COVERLET_JSON_PATH, "utf8");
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

    const jsonReport = parseCoverletJson(json, {
      workspaceFiles: DOTNET_WORKSPACE_FILES,
      reportPath: "golden-reports/coverage.json",
    });
    const xmlReport = parseCoberturaXml(xml, {
      workspaceFiles: DOTNET_WORKSPACE_FILES,
    });

    const metrics = expected.reports.dotnet.baselineMetrics;
    expect(jsonReport.format).toBe("coverlet-json");
    expect(jsonReport.ecosystem).toBe("dotnet");
    expect(jsonReport.unmatchedFiles).toEqual([]);
    expect(jsonReport.coveredLines).toBe(metrics.linesCovered);
    expect(jsonReport.totalLines).toBe(metrics.linesValid);
    expect(jsonReport.lineCoveragePct).toBe(metrics.linesPct);
    expect(jsonReport.coveredBranches).toBe(metrics.branchesCovered);
    expect(jsonReport.totalBranches).toBe(metrics.branchesValid);
    expect(jsonReport.branchCoveragePct).toBe(metrics.branchesPct);

    // Per-file 1:1 parity against Cobertura XML
    expect(jsonReport.files.map((f) => f.path)).toEqual(xmlReport.files.map((f) => f.path));
    for (let i = 0; i < jsonReport.files.length; i++) {
      const jf = jsonReport.files[i];
      const xf = xmlReport.files[i];
      expect(jf?.coveredLines).toEqual(xf?.coveredLines);
      expect(jf?.uncoveredLines).toEqual(xf?.uncoveredLines);
      expect(jf?.coveredBranches).toBe(xf?.coveredBranches);
      expect(jf?.totalBranches).toBe(xf?.totalBranches);
      expect(jf?.lineCoveragePct).toBe(xf?.lineCoveragePct);
      expect(jf?.branchCoveragePct).toBe(xf?.branchCoveragePct);
    }
  });

  it("folds OrderProcessor state-machine and display class and preserves DiscountCalculator branch arms", () => {
    const json = readFileSync(COVERLET_JSON_PATH, "utf8");
    const report = parseCoverletJson(json, { workspaceFiles: DOTNET_WORKSPACE_FILES });

    const orderProcessor = report.files.find(
      (f) => f.path === "dotnet-api/src/DotNetApi/OrderProcessor.cs",
    );
    const processAsync = orderProcessor?.methods.find(
      (m) => m.displayName === "OrderProcessor.ProcessAsync",
    );
    expect(processAsync?.isDemangled).toBe(true);
    expect(processAsync?.lineHits[31]).toBe(4);
    expect(processAsync?.uncoveredLines).toEqual([43, 44, 45]);
    expect(processAsync?.coveredBranches).toBe(4);
    expect(processAsync?.totalBranches).toBe(4);

    const discount = report.files.find(
      (f) => f.path === "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
    );
    expect(discount?.uncoveredLines).toEqual([16, 18, 19]);

    const line13 = discount?.branches.find((b) => b.line === 13);
    expect(line13).toMatchObject({
      coveredArms: 1,
      totalArms: 2,
      conditionCoveragePct: 50,
      hits: [0, 1],
      isPartial: true,
    });

    const line14 = discount?.branches.find((b) => b.line === 14);
    expect(line14).toMatchObject({
      coveredArms: 2,
      totalArms: 6,
      conditionCoveragePct: 33.33,
      isPartial: true,
    });
  });

  it("throws on invalid top-level Coverlet JSON payload", () => {
    expect(() => parseCoverletJson("[]")).toThrow(/object/i);
  });
});
