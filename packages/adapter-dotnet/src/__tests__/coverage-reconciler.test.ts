import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { SymbolRecordSchema } from "@ata/shared";
import { describe, expect, it } from "vitest";
import { parseCoberturaXml } from "../cobertura-parser.js";
import { reconcileDotNetFiles } from "../coverage-reconciler.js";
import { parseCoverletJson } from "../coverlet-json-parser.js";
import { analyzeCSharpFiles } from "../roslyn-bridge.js";

const FIXTURE_ROOT = resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");
const FIXTURE_SRC = resolve(FIXTURE_ROOT, "dotnet-api/src/DotNetApi");
const COBERTURA_PATH = resolve(FIXTURE_ROOT, "golden-reports/coverage.cobertura.xml");
const COVERLET_JSON_PATH = resolve(FIXTURE_ROOT, "golden-reports/coverage.json");

const WORKSPACE_FILES = [
  "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
  "dotnet-api/src/DotNetApi/EligibilityService.cs",
  "dotnet-api/src/DotNetApi/OrderProcessor.cs",
  "dotnet-api/src/DotNetApi/OrdersController.cs",
  "dotnet-api/src/DotNetApi/PricingEngine.cs",
  "dotnet-api/src/DotNetApi/Models/OrderDto.cs",
  "dotnet-api/src/DotNetApi/Sample.Designer.cs",
  "dotnet-api/src/DotNetApi/Migrations/Init.cs",
];

describe("reconcileDotNetFiles", () => {
  it("reconciles Roslyn AST with demangled Cobertura XML and Coverlet JSON reports", async () => {
    const absoluteFiles = [
      resolve(FIXTURE_SRC, "OrderProcessor.cs"),
      resolve(FIXTURE_SRC, "DiscountCalculator.cs"),
      resolve(FIXTURE_SRC, "OrdersController.cs"),
      resolve(FIXTURE_SRC, "EligibilityService.cs"),
      resolve(FIXTURE_SRC, "PricingEngine.cs"),
      resolve(FIXTURE_SRC, "Models/OrderDto.cs"),
    ];

    const astResponse = await analyzeCSharpFiles(absoluteFiles);
    expect(astResponse.errors).toEqual([]);

    const cobertura = parseCoberturaXml(readFileSync(COBERTURA_PATH, "utf8"), {
      workspaceFiles: WORKSPACE_FILES,
    });
    const coverletJson = parseCoverletJson(readFileSync(COVERLET_JSON_PATH, "utf8"), {
      workspaceFiles: WORKSPACE_FILES,
    });

    for (const report of [cobertura, coverletJson]) {
      const reconciled = reconcileDotNetFiles(astResponse.files, report);
      expect(reconciled).toHaveLength(6);

      // Every emitted symbol conforms to @ata/shared's SymbolRecordSchema
      for (const file of reconciled) {
        for (const symbol of file.symbols) {
          expect(() => SymbolRecordSchema.parse(symbol)).not.toThrow();
        }
      }

      const bySuffix = (suffix: string) => {
        const match = reconciled.find((f) => f.path.endsWith(suffix));
        expect(match).toBeDefined();
        return match;
      };

      // (a) OrderProcessor.ProcessAsync: demangled catch block uncovered
      const orderProcessor = bySuffix("OrderProcessor.cs");
      const processAsync = orderProcessor?.symbols.find(
        (s) => s.name === "OrderProcessor.ProcessAsync",
      );
      expect(processAsync?.demangledFrom).toBeDefined();
      expect(processAsync?.uncoveredLineNumbers).toEqual([43, 44, 45]);
      expect(processAsync?.uncoveredErrorPaths.length).toBeGreaterThanOrEqual(1);
      expect(
        processAsync?.uncoveredErrorPaths.some(
          (ep) =>
            ep.kind === "catch" &&
            ep.exceptionType === "InvalidOperationException" &&
            ep.startLine === 43 &&
            ep.endLine === 46,
        ),
      ).toBe(true);
      expect(processAsync?.riskScore ?? 0).toBeGreaterThan(0);

      // (b) DiscountCalculator.CalculateDiscount: partial ?? line 13 & switch line 14
      const discount = bySuffix("DiscountCalculator.cs");
      const calc = discount?.symbols.find((s) => s.name === "DiscountCalculator.CalculateDiscount");
      expect(calc?.partialBranches).toHaveLength(2);
      const nullish = calc?.partialBranches.find((b) => b.line === 13);
      expect(nullish).toMatchObject({
        kind: "nullish-coalescing",
        coveredArms: 1,
        totalArms: 2,
        isPartial: true,
      });
      expect(nullish?.missedDescription).toContain("??");

      const switchBranch = calc?.partialBranches.find((b) => b.line === 14);
      expect(switchBranch).toMatchObject({
        kind: "switch",
        coveredArms: 2,
        totalArms: 6,
        isPartial: true,
      });
      expect(switchBranch?.missedDescription).toContain("16, 18, 19");
      expect(calc?.riskScore ?? 0).toBeGreaterThan(0);

      // (c) OrdersController.ArchiveOrder: zero-coverage public endpoint
      const controller = bySuffix("OrdersController.cs");
      const archive = controller?.symbols.find((s) => s.name === "OrdersController.ArchiveOrder");
      expect(archive).toMatchObject({
        kind: "endpoint",
        isEndpoint: true,
        isZeroCoveragePublic: true,
        coveredLines: 0,
        route: "DELETE /api/orders/{orderId}",
      });
      expect(archive?.riskScore ?? 0).toBeGreaterThan(0);

      // (d) EligibilityService.IsEligible: 100% covered => risk 0
      const eligibility = bySuffix("EligibilityService.cs");
      const isEligible = eligibility?.symbols.find(
        (s) => s.name === "EligibilityService.IsEligible",
      );
      expect(isEligible?.uncoveredLines).toBe(0);
      expect(isEligible?.uncoveredBranches).toBe(0);
      expect(isEligible?.riskScore).toBe(0);

      // (e) PricingEngine.ComputeOrderTotal: 100% covered complex control => risk 0
      const pricing = bySuffix("PricingEngine.cs");
      const compute = pricing?.symbols.find((s) => s.name === "PricingEngine.ComputeOrderTotal");
      expect(compute?.uncoveredLines).toBe(0);
      expect(compute?.uncoveredBranches).toBe(0);
      expect(compute?.riskScore).toBe(0);

      // (f) Models/OrderDto.cs: flagged as auto-property DTO
      const dto = bySuffix("Models/OrderDto.cs");
      expect(dto?.isAutoPropertyDto).toBe(true);
    }
  });
});
