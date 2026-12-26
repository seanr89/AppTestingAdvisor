import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPathRebaser } from "@ata/core";
import { BranchSpanSchema, SymbolRecordSchema } from "@ata/shared";
import { describe, expect, it } from "vitest";
import {
  analyzeTypeScriptFile,
  analyzeTypeScriptFiles,
  toSymbolRecord,
} from "../coverage-reconciler.js";
import { parseIstanbulJson } from "../istanbul-parser.js";
import { parseLcov } from "../lcov-parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const tsAppSrc = path.join(fixtureRoot, "ts-app/src");
const istanbulPath = path.join(fixtureRoot, "golden-reports/coverage-final.json");
const lcovPath = path.join(fixtureRoot, "golden-reports/lcov.info");

const fixtureFileNames = [
  "admin-route.ts",
  "discount-policy.ts",
  "eligibility.ts",
  "payment-client.ts",
  "pricing-engine.ts",
];

const workspacePaths = fixtureFileNames.map((name) => `ts-app/src/${name}`);

function loadFixtureSources() {
  return fixtureFileNames.map((name) => ({
    filePath: `ts-app/src/${name}`,
    sourceText: readFileSync(path.join(tsAppSrc, name), "utf8"),
  }));
}

describe("coverage-reconciler", () => {
  it("reconciles all seeded polyglot TS fixtures against Istanbul JSON", () => {
    const report = parseIstanbulJson(readFileSync(istanbulPath, "utf8"), {
      pathRebaser: createPathRebaser(workspacePaths),
    });
    const covByPath = new Map(report.files.map((f) => [f.path, f]));
    const results = analyzeTypeScriptFiles(loadFixtureSources(), covByPath);
    const byPath = new Map(results.map((r) => [r.filePath, r]));

    // 1. payment-client.ts: untested .catch() and catch blocks
    const payment = byPath.get("ts-app/src/payment-client.ts");
    expect(payment).toBeDefined();
    expect(payment?.uncoveredErrorPaths.some((e) => e.kind === "promise-catch")).toBe(true);
    expect(payment?.uncoveredErrorPaths.some((e) => e.kind === "catch")).toBe(true);
    const processSym = payment?.symbols.find((s) => s.name === "processPayment");
    expect(processSym?.isZeroCoveragePublic).toBe(false);
    expect(processSym?.uncoveredLines).toEqual([20, 21, 25, 26]);
    expect(processSym?.coveredLines).toEqual([12, 13, 16, 17, 18, 23]);
    expect(processSym?.uncoveredErrorPaths.length).toBeGreaterThanOrEqual(2);
    if (processSym !== undefined) {
      const symRecord = SymbolRecordSchema.parse(toSymbolRecord(processSym));
      expect(symRecord.riskScore).toBeGreaterThan(0);
    }

    // 2. discount-policy.ts: 100% line coverage hiding partial ?? and ?: branches
    const discount = byPath.get("ts-app/src/discount-policy.ts");
    expect(discount).toBeDefined();
    expect(discount?.lineCoveragePct).toBe(100);
    expect(discount?.branchCoveragePct).toBe(50);
    expect(discount?.partialBranches).toHaveLength(2);

    const nullishSpan = discount?.partialBranches.find((b) => b.line === 10);
    expect(nullishSpan?.kind).toBe("nullish-coalescing");
    expect(nullishSpan?.missedDescription).toBe(
      "Fallback right-hand side of '??' on line 10 never executed",
    );

    const ternarySpan = discount?.partialBranches.find((b) => b.line === 11);
    expect(ternarySpan?.kind).toBe("ternary");
    expect(ternarySpan?.missedDescription).toBe("True branch of ternary on line 11 never executed");

    const calcSym = discount?.symbols.find((s) => s.name === "calculateDiscount");
    expect(calcSym?.partialBranches).toHaveLength(2);
    expect(calcSym?.uncoveredBranches).toBe(2);
    if (calcSym !== undefined) {
      const symRecord = SymbolRecordSchema.parse(toSymbolRecord(calcSym));
      expect(symRecord.riskScore).toBeGreaterThan(0);
    }

    // 3. admin-route.ts: zero-coverage exported handler
    const admin = byPath.get("ts-app/src/admin-route.ts");
    const adminSym = admin?.symbols.find((s) => s.name === "handlePurgeExpiredOrdersRoute");
    expect(adminSym?.isZeroCoveragePublic).toBe(true);
    expect(adminSym?.coveredLines).toEqual([]);
    expect(adminSym?.uncoveredLines).toHaveLength(10);
    if (adminSym !== undefined) {
      const symRecord = SymbolRecordSchema.parse(toSymbolRecord(adminSym));
      expect(symRecord.riskBreakdown.isZeroCoveragePublic).toBe(true);
      expect(symRecord.riskScore).toBeGreaterThan(0);
    }

    // 4. eligibility.ts: 100%-covered boundary function (risk 0 before mutation testing)
    const eligibility = byPath.get("ts-app/src/eligibility.ts");
    const eligSym = eligibility?.symbols.find((s) => s.name === "isEligible");
    expect(eligSym?.lineCoveragePct).toBe(100);
    expect(eligSym?.uncoveredBranches).toBe(0);
    expect(eligSym?.isZeroCoveragePublic).toBe(false);
    if (eligSym !== undefined) {
      const symRecord = SymbolRecordSchema.parse(toSymbolRecord(eligSym));
      expect(symRecord.riskScore).toBe(0);
    }

    // 5. pricing-engine.ts: 100%-covered complex control (risk strictly 0)
    const pricing = byPath.get("ts-app/src/pricing-engine.ts");
    const pricingSym = pricing?.symbols.find((s) => s.name === "computeOrderTotal");
    expect(pricingSym?.cyclomaticComplexity).toBe(9);
    expect(pricingSym?.lineCoveragePct).toBe(100);
    expect(pricingSym?.branchCoveragePct).toBe(100);
    expect(pricingSym?.partialBranches).toEqual([]);
    expect(pricingSym?.uncoveredErrorPaths).toEqual([]);
    if (pricingSym !== undefined) {
      const symRecord = SymbolRecordSchema.parse(toSymbolRecord(pricingSym));
      expect(symRecord.riskScore).toBe(0);
    }

    // Every reconciled BranchSpan and SymbolRecord validates against @ata/shared schemas.
    for (const file of results) {
      for (const branch of file.branches) {
        expect(() => BranchSpanSchema.parse(branch)).not.toThrow();
      }
      for (const sym of file.symbols) {
        expect(() => SymbolRecordSchema.parse(toSymbolRecord(sym))).not.toThrow();
      }
    }
  });

  it("falls back cleanly to line-level AST branch matching for LCOV reports", () => {
    const lcovReport = parseLcov(readFileSync(lcovPath, "utf8"), {
      pathRebaser: createPathRebaser(workspacePaths),
    });
    const discountCov = lcovReport.files.find((f) => f.path === "ts-app/src/discount-policy.ts");
    expect(discountCov).toBeDefined();

    const reconciled = analyzeTypeScriptFile(
      "ts-app/src/discount-policy.ts",
      readFileSync(path.join(tsAppSrc, "discount-policy.ts"), "utf8"),
      discountCov ?? null,
    );

    expect(reconciled.partialBranches).toHaveLength(2);
    expect(reconciled.partialBranches[0]?.kind).toBe("nullish-coalescing");
    expect(reconciled.partialBranches[0]?.missedDescription).toContain("??");
    expect(reconciled.partialBranches[1]?.kind).toBe("ternary");
    expect(reconciled.partialBranches[1]?.missedDescription).toContain("ternary");
  });

  it("parses and reconciles 220 synthetic TypeScript files in under 1000ms", () => {
    const files = Array.from({ length: 220 }, (_, i) => ({
      filePath: `packages/svc/src/module-${i}.ts`,
      sourceText: `
export function computeItem${i}(value: number | null, flag: boolean): number {
  const base = value ?? ${i};
  if (base < 0) {
    throw new Error("negative");
  }
  try {
    return flag ? base * 2 : base + 1;
  } catch (err) {
    return err instanceof Error ? 0 : -1;
  }
}
`,
    }));

    const start = performance.now();
    const results = analyzeTypeScriptFiles(files);
    const elapsedMs = performance.now() - start;

    expect(results).toHaveLength(220);
    expect(results[0]?.symbols[0]?.name).toBe("computeItem0");
    expect(results[0]?.errorPaths.length).toBeGreaterThanOrEqual(2);
    expect(elapsedMs).toBeLessThan(1000);
  });
});
