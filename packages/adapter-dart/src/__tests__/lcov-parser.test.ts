import { createPathRebaser } from "@ata/core";
import { describe, expect, it } from "vitest";
import { aggregateDartLcovReports, parseDartLcov } from "../lcov-parser.js";
import { detectDartFlutterSdkOnPath } from "../sdk-probe.js";

describe("parseDartLcov", () => {
  it("parses line-only lcov.info gracefully when BRDA records are absent", () => {
    const lcov = [
      "SF:/ci/build/lib/billing_service.dart",
      "DA:2,1",
      "DA:3,0",
      "DA:4,2",
      "LF:3",
      "LH:2",
      "end_of_record",
    ].join("\n");

    const rebaser = createPathRebaser(["lib/billing_service.dart"]);
    const report = parseDartLcov(lcov, { pathRebaser: rebaser, reportPath: "coverage/lcov.info" });

    expect(report.ecosystem).toBe("flutter-dart");
    expect(report.hasBranchRecords).toBe(false);
    expect(report.totalBranches).toBe(0);
    expect(report.branchCoveragePct).toBe(0);
    expect(report.totalLines).toBe(3);
    expect(report.coveredLines).toBe(2);
    expect(report.files[0]).toMatchObject({
      path: "lib/billing_service.dart",
      wasRebased: true,
      coveredLines: [2, 4],
      uncoveredLines: [3],
      hasBranchRecords: false,
    });
  });

  it("parses BRDA branch records when present and aggregates multiple reports", () => {
    const lcovA = [
      "SF:lib/a.dart",
      "DA:1,1",
      "DA:2,0",
      "BRDA:2,0,0,1",
      "BRDA:2,0,1,0",
      "end_of_record",
    ].join("\n");
    const lcovB = ["SF:lib/a.dart", "DA:1,2", "DA:2,3", "end_of_record"].join("\n");

    const repA = parseDartLcov(lcovA);
    const repB = parseDartLcov(lcovB);
    expect(repA.hasBranchRecords).toBe(true);
    expect(repA.files[0]?.branches[0]?.isPartial).toBe(true);
    expect(repA.files[0]?.branchCoveragePct).toBe(50);

    const merged = aggregateDartLcovReports([repA, repB]);
    expect(merged.files[0]?.lineHits[2]).toBe(3);
    expect(merged.files[0]?.hasBranchRecords).toBe(true);
    expect(merged.totalBranches).toBe(2);
    expect(merged.coveredBranches).toBe(1);
  });
});

describe("detectDartFlutterSdkOnPath", () => {
  it("returns structured setup hints when flutter/dart binaries are not on PATH", () => {
    const flutterProbe = detectDartFlutterSdkOnPath("", { requireFlutter: true });
    expect(flutterProbe.hasFlutter).toBe(false);
    expect(flutterProbe.setupHint).toContain("Flutter SDK");

    const dartProbe = detectDartFlutterSdkOnPath("", { requireFlutter: false });
    expect(dartProbe.hasDart).toBe(false);
    expect(dartProbe.setupHint).toContain("Dart SDK");
  });
});
