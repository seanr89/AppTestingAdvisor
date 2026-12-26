import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPathRebaser } from "@ata/core";
import { BranchSpanSchema } from "@ata/shared";
import { describe, expect, it } from "vitest";
import { parseIstanbulJson } from "../istanbul-parser.js";
import { toBranchSpan } from "../types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const istanbulPath = path.join(fixtureRoot, "golden-reports/coverage-final.json");
const expectedGapsPath = path.join(fixtureRoot, "EXPECTED_GAPS.json");

const tsWorkspaceFiles = [
  "ts-app/src/admin-route.ts",
  "ts-app/src/discount-policy.ts",
  "ts-app/src/eligibility.ts",
  "ts-app/src/payment-client.ts",
  "ts-app/src/pricing-engine.ts",
  "ts-app/src/types.d.ts",
  "ts-app/src/index.ts",
];

describe("parseIstanbulJson", () => {
  it("achieves exact 1:1 parity with fixtures/polyglot-sample/EXPECTED_GAPS.json", () => {
    const raw = readFileSync(istanbulPath, "utf8");
    const expectedGaps = JSON.parse(readFileSync(expectedGapsPath, "utf8")) as {
      reports: {
        nodeTs: {
          baselineMetrics: {
            statementsPct: number;
            branchesPct: number;
            functionsPct: number;
            linesPct: number;
            linesCovered: number;
            linesValid: number;
            branchesCovered: number;
            branchesValid: number;
          };
        };
      };
    };

    const baseline = expectedGaps.reports.nodeTs.baselineMetrics;
    const rebaser = createPathRebaser(tsWorkspaceFiles);
    const report = parseIstanbulJson(raw, {
      pathRebaser: rebaser,
      reportPath: "fixtures/polyglot-sample/golden-reports/coverage-final.json",
    });

    expect(report.format).toBe("istanbul-json");
    expect(report.ecosystem).toBe("node-ts");
    expect(report.unmatchedPaths).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.files).toHaveLength(5);

    expect(report.summary.coveredLines).toBe(baseline.linesCovered);
    expect(report.summary.totalLines).toBe(baseline.linesValid);
    expect(report.summary.lineCoveragePct).toBe(baseline.linesPct);
    expect(report.summary.coveredBranches).toBe(baseline.branchesCovered);
    expect(report.summary.totalBranches).toBe(baseline.branchesValid);
    expect(report.summary.branchCoveragePct).toBe(baseline.branchesPct);
    expect(report.summary.functionCoveragePct).toBe(baseline.functionsPct);

    const byPath = new Map(report.files.map((file) => [file.path, file]));

    // admin-route.ts: 0/11 lines, 0/8 branches, 0/1 functions
    const admin = byPath.get("ts-app/src/admin-route.ts");
    expect(admin).toBeDefined();
    expect(admin?.wasRebased).toBe(true);
    expect(admin?.coveredLineCount).toBe(0);
    expect(admin?.totalLines).toBe(11);
    expect(admin?.lineCoveragePct).toBe(0);
    expect(admin?.coveredBranches).toBe(0);
    expect(admin?.totalBranches).toBe(8);
    expect(admin?.branchCoveragePct).toBe(0);
    expect(admin?.coveredFunctions).toBe(0);
    expect(admin?.totalFunctions).toBe(1);
    expect(admin?.uncoveredLines).toEqual([3, 13, 14, 15, 16, 19, 20, 21, 22, 23, 26]);

    // discount-policy.ts: 3/3 lines (100%), 2/4 branches (50%), 1/1 functions
    const discount = byPath.get("ts-app/src/discount-policy.ts");
    expect(discount).toBeDefined();
    expect(discount?.coveredLineCount).toBe(3);
    expect(discount?.totalLines).toBe(3);
    expect(discount?.lineCoveragePct).toBe(100);
    expect(discount?.coveredBranches).toBe(2);
    expect(discount?.totalBranches).toBe(4);
    expect(discount?.branchCoveragePct).toBe(50);
    expect(discount?.coveredFunctions).toBe(1);
    expect(discount?.totalFunctions).toBe(1);
    expect(discount?.branches).toHaveLength(2);

    // Exact branchMap column spans and kind mapping on discount-policy.ts
    const nullishBranch = discount?.branches[0];
    expect(nullishBranch?.line).toBe(10);
    expect(nullishBranch?.column).toBe(19);
    expect(nullishBranch?.endLine).toBe(10);
    expect(nullishBranch?.kind).toBe("logical");
    expect(nullishBranch?.rawType).toBe("binary-expr");
    expect(nullishBranch?.hits).toEqual([1, 0]);
    expect(nullishBranch?.isPartial).toBe(true);
    expect(nullishBranch?.coveredPaths).toBe(1);
    expect(nullishBranch?.totalPaths).toBe(2);
    expect(nullishBranch?.missedSummary).toContain("Right-hand fallback");
    expect(nullishBranch?.armLocations).toHaveLength(2);

    const ternaryBranch = discount?.branches[1];
    expect(ternaryBranch?.line).toBe(11);
    expect(ternaryBranch?.column).toBe(20);
    expect(ternaryBranch?.kind).toBe("ternary");
    expect(ternaryBranch?.rawType).toBe("cond-expr");
    expect(ternaryBranch?.hits).toEqual([0, 1]);
    expect(ternaryBranch?.isPartial).toBe(true);
    expect(ternaryBranch?.missedSummary).toContain("True (?) arm missed");

    // eligibility.ts: 1/1 lines, 0/0 branches (100%), 1/1 functions
    const eligibility = byPath.get("ts-app/src/eligibility.ts");
    expect(eligibility).toBeDefined();
    expect(eligibility?.coveredLineCount).toBe(1);
    expect(eligibility?.totalLines).toBe(1);
    expect(eligibility?.lineCoveragePct).toBe(100);
    expect(eligibility?.totalBranches).toBe(0);
    expect(eligibility?.branchCoveragePct).toBe(100);
    expect(eligibility?.coveredFunctions).toBe(1);
    expect(eligibility?.totalFunctions).toBe(1);

    // payment-client.ts: 6/10 lines (60%), 2/6 branches (33.33%), 1/2 functions
    const payment = byPath.get("ts-app/src/payment-client.ts");
    expect(payment).toBeDefined();
    expect(payment?.coveredLineCount).toBe(6);
    expect(payment?.totalLines).toBe(10);
    expect(payment?.lineCoveragePct).toBe(60);
    expect(payment?.coveredBranches).toBe(2);
    expect(payment?.totalBranches).toBe(6);
    expect(payment?.branchCoveragePct).toBe(33.33);
    expect(payment?.coveredFunctions).toBe(1);
    expect(payment?.totalFunctions).toBe(2);
    expect(payment?.uncoveredLines).toEqual([20, 21, 25, 26]);

    // pricing-engine.ts: 22/22 lines (100%), 13/13 branches (100%), 1/1 functions
    const pricing = byPath.get("ts-app/src/pricing-engine.ts");
    expect(pricing).toBeDefined();
    expect(pricing?.coveredLineCount).toBe(22);
    expect(pricing?.totalLines).toBe(22);
    expect(pricing?.lineCoveragePct).toBe(100);
    expect(pricing?.coveredBranches).toBe(13);
    expect(pricing?.totalBranches).toBe(13);
    expect(pricing?.branchCoveragePct).toBe(100);
    expect(pricing?.branches.find((b) => b.line === 20)?.kind).toBe("switch");
    expect(pricing?.branches.find((b) => b.line === 33)?.kind).toBe("if");

    // Every parsed branch converts cleanly into an @ata/shared BranchSpan.
    for (const file of report.files) {
      for (const branch of file.branches) {
        const span = toBranchSpan(branch);
        expect(() => BranchSpanSchema.parse(span)).not.toThrow();
      }
    }
  });

  it("maps default-arg branch kind and preserves unmatched paths per strategy", () => {
    const payload = {
      "/ci/repo/src/greeter.ts": {
        path: "/ci/repo/src/greeter.ts",
        statementMap: {
          "0": { start: { line: 2, column: 2 }, end: { line: 2, column: 25 } },
        },
        fnMap: {
          "0": {
            name: "greet",
            decl: { start: { line: 1, column: 16 }, end: { line: 1, column: 21 } },
            loc: { start: { line: 1, column: 40 }, end: { line: 3, column: 1 } },
          },
        },
        branchMap: {
          "0": {
            type: "default-arg",
            loc: { start: { line: 1, column: 22 }, end: { line: 1, column: 38 } },
            locations: [
              { start: { line: 1, column: 22 }, end: { line: 1, column: 26 } },
              { start: { line: 1, column: 29 }, end: { line: 1, column: 38 } },
            ],
          },
        },
        s: { "0": 1 },
        f: { "0": 1 },
        b: { "0": [1, 0] },
      },
      "/ci/repo/src/unknown.ts": {
        path: "/ci/repo/src/unknown.ts",
        statementMap: {
          "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
        },
        fnMap: {},
        branchMap: {},
        s: { "0": 0 },
        f: {},
        b: {},
      },
    };

    const rebaser = createPathRebaser(["packages/app/src/greeter.ts"]);
    const skipped = parseIstanbulJson(payload, { pathRebaser: rebaser });
    expect(skipped.files).toHaveLength(1);
    expect(skipped.unmatchedPaths).toEqual(["/ci/repo/src/unknown.ts"]);
    const branch = skipped.files[0]?.branches[0];
    expect(branch?.kind).toBe("default-arg");
    expect(branch?.column).toBe(22);
    expect(branch?.endColumn).toBe(38);
    expect(branch?.missedSummary).toBe("Default fallback path missed");

    const kept = parseIstanbulJson(payload, {
      pathRebaser: rebaser,
      unmatchedStrategy: "keep-normalized",
    });
    expect(kept.files).toHaveLength(2);
    expect(kept.unmatchedPaths).toEqual(["/ci/repo/src/unknown.ts"]);
  });

  it("throws on malformed JSON or non-object top-level payload", () => {
    expect(() => parseIstanbulJson("{not json")).toThrow(/Invalid Istanbul JSON payload/);
    expect(() => parseIstanbulJson("[]")).toThrow(/expected a top-level object/);
  });
});
