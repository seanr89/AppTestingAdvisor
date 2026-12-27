import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { detectWorkspace } from "../detector.js";
import {
  createPathRebaser,
  inferReportBaseDir,
  normalizeCoveragePath,
  rebaseCoveragePath,
} from "../path-rebaser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const GOLDEN_DIR = path.join(FIXTURE_DIR, "golden-reports");

describe("normalizeCoveragePath", () => {
  it("normalizes Windows backslashes, file:// URLs, ./ prefixes, and redundant slashes", () => {
    expect(normalizeCoveragePath("C:\\repo\\Api\\OrderService.cs")).toBe(
      "C:/repo/Api/OrderService.cs",
    );
    expect(normalizeCoveragePath("file:///app/src/index.ts")).toBe("/app/src/index.ts");
    expect(normalizeCoveragePath("file://localhost/home/runner/work/app/src/a.ts")).toBe(
      "/home/runner/work/app/src/a.ts",
    );
    expect(normalizeCoveragePath("file:///C:/repo/My%20App/Service.cs")).toBe(
      "C:/repo/My App/Service.cs",
    );
    expect(normalizeCoveragePath("./src//nested/./file.ts")).toBe("src/nested/file.ts");
    expect(normalizeCoveragePath("/app/packages/../src/file.ts")).toBe("/app/src/file.ts");
  });
});

describe("createPathRebaser", () => {
  const workspaceFiles = [
    "apps/api/src/OrderService.cs",
    "apps/web/src/checkout.ts",
    "packages/billing/src/invoice.ts",
  ];

  it("rebases Docker, GitHub Actions, Windows, and file:// paths via longest suffix", () => {
    const rebaser = createPathRebaser(workspaceFiles);

    expect(rebaser.rebase("/app/apps/web/src/checkout.ts")).toBe("apps/web/src/checkout.ts");
    expect(rebaser.rebase("/home/runner/work/org/repo/apps/api/src/OrderService.cs")).toBe(
      "apps/api/src/OrderService.cs",
    );
    expect(rebaser.rebase("C:\\repo\\apps\\api\\src\\OrderService.cs")).toBe(
      "apps/api/src/OrderService.cs",
    );
    expect(rebaser.rebase("c:\\ci\\apps\\api\\src\\orderservice.cs")).toBe(
      "apps/api/src/OrderService.cs",
    );
    expect(rebaser.rebase("file:///workspace/packages/billing/src/invoice.ts")).toBe(
      "packages/billing/src/invoice.ts",
    );
    expect(rebaser.rebase("/unrelated/project/missing.ts")).toBeNull();

    const mappings = rebaser.getDetectedMappings();
    expect(mappings).toEqual(
      expect.arrayContaining([
        { from: "/app", to: "" },
        { from: "/home/runner/work/org/repo", to: "" },
        { from: "C:/repo", to: "" },
        { from: "/workspace", to: "" },
      ]),
    );
  });

  it("prefers explicit PathMapping overrides and returns null on unmatched or ambiguous ties", () => {
    const files = ["pkg-a/src/index.ts", "pkg-b/src/index.ts", "pkg-a/src/unique.ts"];
    const rebaser = createPathRebaser(files);

    // Ambiguous tie before any prefix mapping is known.
    expect(rebaser.rebase("/ci/src/index.ts")).toBeNull();

    // Explicit mapping resolves cleanly.
    expect(
      rebaseCoveragePath("/foreign/a/src/index.ts", files, [{ from: "/foreign/a", to: "pkg-a" }]),
    ).toBe("pkg-a/src/index.ts");

    // Once a unique file establishes a detected mapping, ambiguous siblings resolve.
    expect(rebaser.rebase("/ci/pkg-b/src/index.ts")).toBe("pkg-b/src/index.ts");
    expect(rebaser.rebase("/nonexistent/file.ts")).toBeNull();
  });

  it("uses inferReportBaseDir and withBaseDir to disambiguate duplicate relative paths across packages", () => {
    expect(inferReportBaseDir("packages/api/tests/coverage/lcov.info")).toBe("packages/api/tests");
    expect(
      inferReportBaseDir("services/api/tests/Api.Tests/TestResults/r1/coverage.cobertura.xml"),
    ).toBe("services/api/tests/Api.Tests");
    expect(inferReportBaseDir("coverage/coverage-final.json")).toBe("");
    expect(inferReportBaseDir("TestResults/run/coverage.json")).toBe("");

    const files = ["packages/api/src/service.ts", "packages/billing/src/service.ts"];
    const baseRebaser = createPathRebaser(files);

    // Without baseDir, `src/service.ts` is an ambiguous tie.
    expect(baseRebaser.rebase("src/service.ts")).toBeNull();

    // Scoped to packages/api/tests, both `../src/service.ts` and `src/service.ts` resolve unambiguously.
    const apiTestsRebaser = baseRebaser.withBaseDir(
      inferReportBaseDir("packages/api/tests/coverage/lcov.info"),
    );
    expect(apiTestsRebaser.rebase("../src/service.ts")).toBe("packages/api/src/service.ts");
    expect(apiTestsRebaser.rebase("src/service.ts")).toBe("packages/api/src/service.ts");

    const billingRebaser = baseRebaser.withBaseDir(
      inferReportBaseDir("packages/billing/coverage/lcov.info"),
    );
    expect(billingRebaser.rebase("src/service.ts")).toBe("packages/billing/src/service.ts");
  });
});

describe("PathRebaser against real fixtures/polyglot-sample golden reports", () => {
  const detection = detectWorkspace(FIXTURE_DIR);
  // Include excluded files as workspace candidates so we can verify every raw report entry rebases.
  const allFixtureFiles = [...detection.sourceFiles, ...detection.excludedFiles.map((f) => f.path)];

  it("rebases every path in golden-reports/coverage-final.json (Istanbul JSON)", () => {
    const rebaser = createPathRebaser(allFixtureFiles);
    const json = JSON.parse(
      readFileSync(path.join(GOLDEN_DIR, "coverage-final.json"), "utf8"),
    ) as Record<string, unknown>;

    const keys = Object.keys(json);
    expect(keys.length).toBeGreaterThanOrEqual(5);
    for (const rawKey of keys) {
      const rebased = rebaser.rebase(rawKey);
      expect(rebased, `Failed to rebase Istanbul key: ${rawKey}`).toMatch(/^ts-app\/src\/.+\.ts$/);
      expect(allFixtureFiles).toContain(rebased);
    }

    const mappings = rebaser.getDetectedMappings();
    expect(mappings.length).toBeGreaterThanOrEqual(1);
    expect(mappings[0]?.from).toContain("swarm-fixtures-");
  });

  it("rebases every SF: entry in golden-reports/lcov.info", () => {
    const rebaser = createPathRebaser(allFixtureFiles);
    const lcov = readFileSync(path.join(GOLDEN_DIR, "lcov.info"), "utf8");
    const sfPaths = [...lcov.matchAll(/^SF:(.+)$/gm)].map((m) => (m[1] ?? "").trim());

    expect(sfPaths.length).toBeGreaterThanOrEqual(5);
    for (const sfPath of sfPaths) {
      const rebased = rebaser.rebase(sfPath);
      expect(rebased, `Failed to rebase LCOV SF path: ${sfPath}`).toMatch(/^ts-app\/src\/.+\.ts$/);
      expect(allFixtureFiles).toContain(rebased);
    }
  });

  it("rebases every filename + source in golden-reports/coverage.cobertura.xml", () => {
    const rebaser = createPathRebaser(allFixtureFiles);
    const xml = readFileSync(path.join(GOLDEN_DIR, "coverage.cobertura.xml"), "utf8");
    const sources = [...xml.matchAll(/<source>(.*?)<\/source>/g)].map((m) => (m[1] ?? "").trim());
    const filenames = [...new Set([...xml.matchAll(/filename="([^"]+)"/g)].map((m) => m[1] ?? ""))];

    expect(sources.length).toBeGreaterThanOrEqual(1);
    expect(filenames.length).toBeGreaterThanOrEqual(8);

    for (const filename of filenames) {
      const rebased = rebaser.rebaseCobertura(filename, sources);
      expect(rebased, `Failed to rebase Cobertura filename: ${filename}`).toMatch(
        /^dotnet-api\/src\/DotNetApi\/.+\.cs$/,
      );
      expect(allFixtureFiles).toContain(rebased);
    }
  });

  it("rebases every file key in golden-reports/coverage.json (Coverlet JSON)", () => {
    const rebaser = createPathRebaser(allFixtureFiles);
    const coverlet = JSON.parse(
      readFileSync(path.join(GOLDEN_DIR, "coverage.json"), "utf8"),
    ) as Record<string, Record<string, unknown>>;

    const rawFiles = Object.values(coverlet).flatMap((mod) => Object.keys(mod));
    expect(rawFiles.length).toBeGreaterThanOrEqual(8);
    for (const rawFile of rawFiles) {
      const rebased = rebaser.rebase(rawFile);
      expect(rebased, `Failed to rebase Coverlet key: ${rawFile}`).toMatch(
        /^dotnet-api\/src\/DotNetApi\/.+\.cs$/,
      );
      expect(allFixtureFiles).toContain(rebased);
    }
  });
});
