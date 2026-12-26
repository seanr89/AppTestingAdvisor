import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkFileStaleness,
  checkWorkspaceStaleness,
  isCoverageTimestampStale,
  isReportStaleForSources,
} from "../staleness.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("isCoverageTimestampStale & isReportStaleForSources", () => {
  it("compares timestamps accurately with optional tolerance", () => {
    expect(isCoverageTimestampStale(1000, 2000)).toBe(false);
    expect(isCoverageTimestampStale(2000, 2000)).toBe(false);
    expect(isCoverageTimestampStale(2001, 2000)).toBe(true);
    expect(isCoverageTimestampStale(2050, 2000, 100)).toBe(false);
    expect(isCoverageTimestampStale(2101, 2000, 100)).toBe(true);
    expect(isCoverageTimestampStale(null, 2000)).toBe(false);
    expect(isCoverageTimestampStale(2000, undefined)).toBe(false);
    expect(isCoverageTimestampStale(Number.NaN, 2000)).toBe(false);

    expect(isReportStaleForSources([100, 500, 1000], 1000)).toBe(false);
    expect(isReportStaleForSources([100, 1500, 1000], 1000)).toBe(true);
  });
});

describe("checkFileStaleness & checkWorkspaceStaleness", () => {
  it("handles fresh, stale, missing-report, and missing-source cases via injected mtimeProvider", () => {
    const mtimes = new Map<string, number>([
      ["src/fresh.ts", 1000],
      ["src/equal.ts", 2000],
      ["src/stale.ts", 3500],
      ["coverage/lcov.info", 2000],
    ]);
    const mtimeProvider = (filePath: string) => mtimes.get(filePath) ?? null;

    expect(checkFileStaleness("src/fresh.ts", "coverage/lcov.info", { mtimeProvider })).toEqual({
      filePath: "src/fresh.ts",
      reportPath: "coverage/lcov.info",
      sourceMtimeMs: 1000,
      reportMtimeMs: 2000,
      isCoverageStale: false,
      status: "fresh",
    });

    expect(checkFileStaleness("src/equal.ts", "coverage/lcov.info", { mtimeProvider }).status).toBe(
      "fresh",
    );

    expect(checkFileStaleness("src/stale.ts", "coverage/lcov.info", { mtimeProvider })).toEqual({
      filePath: "src/stale.ts",
      reportPath: "coverage/lcov.info",
      sourceMtimeMs: 3500,
      reportMtimeMs: 2000,
      isCoverageStale: true,
      status: "stale",
    });

    expect(checkFileStaleness("src/fresh.ts", "coverage/missing.info", { mtimeProvider })).toEqual({
      filePath: "src/fresh.ts",
      reportPath: "coverage/missing.info",
      sourceMtimeMs: 1000,
      reportMtimeMs: null,
      isCoverageStale: false,
      status: "missing-report",
    });

    expect(checkFileStaleness("src/fresh.ts", null, { mtimeProvider }).status).toBe(
      "missing-report",
    );

    expect(checkFileStaleness("src/gone.ts", "coverage/lcov.info", { mtimeProvider })).toEqual({
      filePath: "src/gone.ts",
      reportPath: "coverage/lcov.info",
      sourceMtimeMs: null,
      reportMtimeMs: 2000,
      isCoverageStale: false,
      status: "missing-source",
    });

    const workspace = checkWorkspaceStaleness(
      [
        { filePath: "src/fresh.ts", reportPath: "coverage/lcov.info" },
        { filePath: "src/stale.ts", reportPath: "coverage/lcov.info" },
        { filePath: "src/orphan.ts", reportPath: null },
      ],
      { mtimeProvider },
    );

    expect(workspace.isStale).toBe(true);
    expect(workspace.staleFiles).toEqual(["src/stale.ts"]);
    expect(workspace.missingReportFiles).toEqual(["src/orphan.ts"]);
    expect(workspace.results).toHaveLength(3);
  });

  it("reads real filesystem mtimes with the default provider", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ata-stale-"));
    tempDirs.push(dir);
    const sourceFile = path.join(dir, "index.ts");
    const reportFile = path.join(dir, "lcov.info");

    writeFileSync(sourceFile, "export const x = 1;\n");
    writeFileSync(reportFile, "SF:index.ts\nend_of_record\n");

    const oldTime = new Date("2026-01-01T00:00:00Z");
    const newTime = new Date("2026-01-02T00:00:00Z");

    utimesSync(sourceFile, oldTime, oldTime);
    utimesSync(reportFile, newTime, newTime);
    expect(checkFileStaleness(sourceFile, reportFile).isCoverageStale).toBe(false);

    utimesSync(sourceFile, newTime, newTime);
    utimesSync(reportFile, oldTime, oldTime);
    expect(checkFileStaleness(sourceFile, reportFile).isCoverageStale).toBe(true);
  });
});
