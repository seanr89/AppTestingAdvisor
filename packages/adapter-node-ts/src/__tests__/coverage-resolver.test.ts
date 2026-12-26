import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPathRebaser } from "@ata/core";
import { FileAnalysisRecordSchema } from "@ata/shared";
import { describe, expect, it } from "vitest";
import { parseCoberturaXml } from "../cobertura-parser.js";
import { resolveCoverageReports, toFileAnalysisCoverageFields } from "../coverage-resolver.js";
import { parseIstanbulJson } from "../istanbul-parser.js";
import { parseLcov } from "../lcov-parser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const istanbulPath = path.join(fixtureRoot, "golden-reports/coverage-final.json");
const lcovPath = path.join(fixtureRoot, "golden-reports/lcov.info");

const tsWorkspaceFiles = [
  "ts-app/src/admin-route.ts",
  "ts-app/src/discount-policy.ts",
  "ts-app/src/eligibility.ts",
  "ts-app/src/payment-client.ts",
  "ts-app/src/pricing-engine.ts",
];

describe("resolveCoverageReports", () => {
  it("prioritizes istanbul-json > lcov > cobertura-xml and preserves exact branchMap column spans", () => {
    const istanbulRaw = readFileSync(istanbulPath, "utf8");
    const lcovRaw = readFileSync(lcovPath, "utf8");

    const coberturaOverlap = `<?xml version="1.0" encoding="UTF-8"?>
<coverage line-rate="1" branch-rate="1">
  <sources><source>/ci/workspace</source></sources>
  <packages>
    <package name="ts-app">
      <classes>
        <class name="discount" filename="ts-app/src/discount-policy.ts">
          <lines>
            <line number="10" hits="99" branch="true" condition-coverage="100% (2/2)"/>
            <line number="11" hits="99" branch="true" condition-coverage="100% (2/2)"/>
            <line number="12" hits="99" branch="false"/>
          </lines>
        </class>
      </classes>
    </package>
  </packages>
</coverage>`;

    const istanbul = parseIstanbulJson(istanbulRaw, {
      pathRebaser: createPathRebaser(tsWorkspaceFiles),
      reportPath: "golden-reports/coverage-final.json",
    });
    const lcov = parseLcov(lcovRaw, {
      pathRebaser: createPathRebaser(tsWorkspaceFiles),
      reportPath: "golden-reports/lcov.info",
    });
    const cobertura = parseCoberturaXml(coberturaOverlap, {
      pathRebaser: createPathRebaser(tsWorkspaceFiles),
      reportPath: "coverage/cobertura-coverage.xml",
    });

    // Pass reports in reverse priority order to prove priority is independent of input order.
    const resolved = resolveCoverageReports([cobertura, lcov, istanbul]);

    expect(resolved.files).toHaveLength(5);
    expect(resolved.reports).toHaveLength(3);
    expect(resolved.summary.coveredLines).toBe(32);
    expect(resolved.summary.totalLines).toBe(47);
    expect(resolved.summary.lineCoveragePct).toBe(68.08);
    expect(resolved.summary.coveredBranches).toBe(17);
    expect(resolved.summary.totalBranches).toBe(31);
    expect(resolved.summary.branchCoveragePct).toBe(54.83);

    const discount = resolved.files.find((f) => f.path === "ts-app/src/discount-policy.ts");
    expect(discount).toBeDefined();
    expect(discount?.sourceFormat).toBe("istanbul-json");
    expect(discount?.coverageReportPath).toBe("golden-reports/coverage-final.json");
    // Must keep Istanbul's 2/4 branches and exact column spans (not Cobertura's 99 hits / 100%).
    expect(discount?.coveredBranches).toBe(2);
    expect(discount?.totalBranches).toBe(4);
    expect(discount?.branches[0]?.column).toBe(19);
    expect(discount?.branches[1]?.column).toBe(20);
    expect(discount?.branches[1]?.kind).toBe("ternary");
    expect(discount?.lineHits["10"]).toBe(1);

    const discountOverride = resolved.precedenceOverrides.find(
      (o) => o.path === "ts-app/src/discount-policy.ts",
    );
    expect(discountOverride?.selectedFormat).toBe("istanbul-json");
    expect(discountOverride?.ignoredFormats).toEqual(
      expect.arrayContaining(["cobertura-xml", "lcov"]),
    );

    // Output coverage fields fit cleanly into @ata/shared FileAnalysisRecordSchema.
    if (discount !== undefined) {
      const fullRecord = FileAnalysisRecordSchema.parse({
        ...toFileAnalysisCoverageFields(discount),
        commits90d: 0,
        inCurrentDiff: false,
        changedLinesInDiff: [],
        isCoverageStale: false,
        symbols: [],
        linkedTestFiles: [],
        survivingMutants: [],
        advisories: [],
        riskScore: 0,
      });
      expect(fullRecord.path).toBe("ts-app/src/discount-policy.ts");
      expect(fullRecord.branches[1]?.kind).toBe("ternary");
    }
  });

  it("prefers lcov over cobertura-xml when istanbul-json is absent", () => {
    const lcov = parseLcov(
      [
        "SF:packages/web/src/app.ts",
        "DA:1,2",
        "DA:2,0",
        "BRDA:1,0,0,1",
        "BRDA:1,0,1,0",
        "end_of_record",
      ].join("\n"),
      { reportPath: "packages/web/coverage/lcov.info" },
    );
    const cobertura = parseCoberturaXml(
      `<?xml version="1.0"?>
<coverage>
  <packages><package name="web"><classes>
    <class name="app" filename="packages/web/src/app.ts">
      <lines>
        <line number="1" hits="10" branch="true" condition-coverage="100% (2/2)"/>
        <line number="2" hits="10" branch="false"/>
      </lines>
    </class>
  </classes></package></packages>
</coverage>`,
      { reportPath: "packages/web/coverage/cobertura.xml" },
    );

    const resolved = resolveCoverageReports([cobertura, lcov]);
    expect(resolved.files).toHaveLength(1);
    expect(resolved.files[0]?.sourceFormat).toBe("lcov");
    expect(resolved.files[0]?.lineCoveragePct).toBe(50);
    expect(resolved.files[0]?.branchCoveragePct).toBe(50);
    expect(resolved.precedenceOverrides).toEqual([
      {
        path: "packages/web/src/app.ts",
        selectedFormat: "lcov",
        ignoredFormats: ["cobertura-xml"],
      },
    ]);
  });

  it("merges non-overlapping monorepo packages cleanly across different formats", () => {
    const webIstanbul = parseIstanbulJson(
      {
        "packages/web/src/view.ts": {
          path: "packages/web/src/view.ts",
          statementMap: {
            "0": { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
            "1": { start: { line: 2, column: 0 }, end: { line: 2, column: 10 } },
          },
          fnMap: {},
          branchMap: {},
          s: { "0": 1, "1": 1 },
          f: {},
          b: {},
        },
      },
      { reportPath: "packages/web/coverage/coverage-final.json" },
    );

    const workerLcov = parseLcov(
      ["SF:packages/worker/src/job.ts", "DA:1,1", "DA:2,0", "end_of_record"].join("\n"),
      { reportPath: "packages/worker/coverage/lcov.info" },
    );

    const cliCobertura = parseCoberturaXml(
      `<?xml version="1.0"?>
<coverage>
  <packages><package name="cli"><classes>
    <class name="main" filename="packages/cli/src/main.ts">
      <lines>
        <line number="1" hits="1" branch="true" condition-coverage="50% (1/2)"/>
      </lines>
    </class>
  </classes></package></packages>
</coverage>`,
      { reportPath: "packages/cli/coverage/cobertura.xml" },
    );

    const resolved = resolveCoverageReports([webIstanbul, workerLcov, cliCobertura]);
    expect(resolved.files.map((f) => f.path)).toEqual([
      "packages/cli/src/main.ts",
      "packages/web/src/view.ts",
      "packages/worker/src/job.ts",
    ]);
    expect(resolved.precedenceOverrides).toEqual([]);
    expect(resolved.summary.totalLines).toBe(5);
    expect(resolved.summary.coveredLines).toBe(4);
    expect(resolved.summary.lineCoveragePct).toBe(80);
    expect(resolved.summary.totalBranches).toBe(2);
    expect(resolved.summary.coveredBranches).toBe(1);
    expect(resolved.summary.branchCoveragePct).toBe(50);
  });

  it("merges same-format sharded reports for the same file using max hits", () => {
    const shardA = parseLcov(
      [
        "SF:src/shared.ts",
        "DA:1,1",
        "DA:2,0",
        "BRDA:1,0,0,1",
        "BRDA:1,0,1,0",
        "end_of_record",
      ].join("\n"),
      { reportPath: "shard-a/lcov.info" },
    );
    const shardB = parseLcov(
      [
        "SF:src/shared.ts",
        "DA:1,0",
        "DA:2,3",
        "BRDA:1,0,0,0",
        "BRDA:1,0,1,2",
        "end_of_record",
      ].join("\n"),
      { reportPath: "shard-b/lcov.info" },
    );

    const resolved = resolveCoverageReports([shardA, shardB]);
    expect(resolved.files).toHaveLength(1);
    expect(resolved.files[0]?.coveredLines).toEqual([1, 2]);
    expect(resolved.files[0]?.uncoveredLines).toEqual([]);
    expect(resolved.files[0]?.coveredBranches).toBe(2);
    expect(resolved.files[0]?.totalBranches).toBe(2);
    expect(resolved.files[0]?.branchCoveragePct).toBe(100);
    expect(resolved.precedenceOverrides).toEqual([]);
  });
});
