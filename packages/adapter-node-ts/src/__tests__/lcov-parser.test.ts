import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPathRebaser } from "@ata/core";
import { BranchSpanSchema } from "@ata/shared";
import { describe, expect, it } from "vitest";
import { parseIstanbulJson } from "../istanbul-parser.js";
import { parseLcov } from "../lcov-parser.js";
import { toBranchSpan } from "../types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const lcovPath = path.join(fixtureRoot, "golden-reports/lcov.info");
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

describe("parseLcov", () => {
  it("achieves exact 1:1 line and branch parity with EXPECTED_GAPS.json and Istanbul JSON", () => {
    const lcovRaw = readFileSync(lcovPath, "utf8");
    const istanbulRaw = readFileSync(istanbulPath, "utf8");
    const expectedGaps = JSON.parse(readFileSync(expectedGapsPath, "utf8")) as {
      reports: {
        nodeTs: {
          baselineMetrics: {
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
    const lcovReport = parseLcov(lcovRaw, {
      pathRebaser: rebaser,
      reportPath: "fixtures/polyglot-sample/golden-reports/lcov.info",
    });
    const istanbulReport = parseIstanbulJson(istanbulRaw, {
      pathRebaser: createPathRebaser(tsWorkspaceFiles),
    });

    expect(lcovReport.format).toBe("lcov");
    expect(lcovReport.ecosystem).toBe("node-ts");
    expect(lcovReport.unmatchedPaths).toEqual([]);
    expect(lcovReport.warnings).toEqual([]);
    expect(lcovReport.files).toHaveLength(5);

    expect(lcovReport.summary.coveredLines).toBe(baseline.linesCovered);
    expect(lcovReport.summary.totalLines).toBe(baseline.linesValid);
    expect(lcovReport.summary.lineCoveragePct).toBe(baseline.linesPct);
    expect(lcovReport.summary.coveredBranches).toBe(baseline.branchesCovered);
    expect(lcovReport.summary.totalBranches).toBe(baseline.branchesValid);
    expect(lcovReport.summary.branchCoveragePct).toBe(baseline.branchesPct);
    expect(lcovReport.summary.functionCoveragePct).toBe(baseline.functionsPct);

    // Exact per-file parity with Istanbul JSON output
    expect(lcovReport.files.map((f) => f.path)).toEqual(istanbulReport.files.map((f) => f.path));

    for (let i = 0; i < lcovReport.files.length; i += 1) {
      const lcovFile = lcovReport.files[i];
      const istanbulFile = istanbulReport.files[i];
      expect(lcovFile?.coveredLines).toEqual(istanbulFile?.coveredLines);
      expect(lcovFile?.uncoveredLines).toEqual(istanbulFile?.uncoveredLines);
      expect(lcovFile?.lineCoveragePct).toBe(istanbulFile?.lineCoveragePct);
      expect(lcovFile?.totalBranches).toBe(istanbulFile?.totalBranches);
      expect(lcovFile?.coveredBranches).toBe(istanbulFile?.coveredBranches);
      expect(lcovFile?.branchCoveragePct).toBe(istanbulFile?.branchCoveragePct);
      expect(lcovFile?.totalFunctions).toBe(istanbulFile?.totalFunctions);
      expect(lcovFile?.coveredFunctions).toBe(istanbulFile?.coveredFunctions);

      for (const branch of lcovFile?.branches ?? []) {
        expect(() => BranchSpanSchema.parse(toBranchSpan(branch))).not.toThrow();
      }
    }
  });

  it("handles BRDA dash markers, 3-arg FN records, CRLF, and missing end_of_record", () => {
    const raw = [
      "TN:unit",
      "SF:src/helper.ts",
      "FN:5,12,computeValue",
      "FNDA:2,computeValue",
      "DA:6,2",
      "DA:7,0",
      "BRDA:6,0,0,2",
      "BRDA:6,0,1,-",
      "LF:2",
      "LH:1",
      "BRF:2",
      "BRH:1",
      "garbage_line_without_colon",
    ].join("\r\n");

    const report = parseLcov(raw);
    expect(report.files).toHaveLength(1);
    expect(report.warnings).toHaveLength(1);

    const file = report.files[0];
    expect(file?.path).toBe("src/helper.ts");
    expect(file?.coveredLines).toEqual([6]);
    expect(file?.uncoveredLines).toEqual([7]);
    expect(file?.lineCoveragePct).toBe(50);
    expect(file?.functions[0]).toEqual({
      id: "computeValue",
      name: "computeValue",
      line: 5,
      endLine: 12,
      hits: 2,
    });
    expect(file?.branches[0]?.hits).toEqual([2, 0]);
    expect(file?.branches[0]?.isPartial).toBe(true);
    expect(file?.branches[0]?.coveredPaths).toBe(1);
    expect(file?.branches[0]?.totalPaths).toBe(2);
  });
});
