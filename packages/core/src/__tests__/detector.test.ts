import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { detectReportEcosystem, detectReportFormat, detectWorkspace } from "../detector.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures/polyglot-sample");
const EXPECTED_GAPS = JSON.parse(
  readFileSync(path.join(FIXTURE_DIR, "EXPECTED_GAPS.json"), "utf8"),
) as {
  gaps: Array<{ file: string }>;
  fullyCoveredControls: Array<{ file: string }>;
  excludedNoiseFiles: Array<{ file: string; reason: string }>;
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("detectWorkspace on fixtures/polyglot-sample", () => {
  it("detects both Node/TS and .NET projects and filters out all seeded noise files", () => {
    const result = detectWorkspace(FIXTURE_DIR);

    expect(result.ecosystems).toEqual(["dotnet", "node-ts"]);
    expect(result.warnings).toEqual([]);

    const tsProject = result.projects.find((p) => p.path === "ts-app");
    expect(tsProject).toMatchObject({
      path: "ts-app",
      ecosystem: "node-ts",
    });
    expect(tsProject?.manifests).toContain("package.json");
    expect(tsProject?.manifests).toContain("tsconfig.json");

    const dotnetSlnProject = result.projects.find(
      (p) => p.path === "dotnet-api" && p.ecosystem === "dotnet",
    );
    expect(dotnetSlnProject).toMatchObject({
      path: "dotnet-api",
      name: "DotNetApi",
      ecosystem: "dotnet",
      manifests: ["DotNetApi.sln"],
    });

    // golden-reports/* are NOT auto-discovered unless explicitly passed.
    expect(result.reports).toEqual([]);

    // Every noise file must be filtered out of sourceFiles and present in excludedFiles.
    const excludedPaths = new Set(result.excludedFiles.map((f) => f.path));
    for (const noise of EXPECTED_GAPS.excludedNoiseFiles) {
      expect(result.sourceFiles).not.toContain(noise.file);
      expect(excludedPaths.has(noise.file)).toBe(true);
    }

    // Every seeded gap file and fully-covered control must remain in sourceFiles.
    const realFiles = new Set([
      ...EXPECTED_GAPS.gaps.map((g) => g.file),
      ...EXPECTED_GAPS.fullyCoveredControls.map((c) => c.file),
    ]);
    for (const file of realFiles) {
      expect(result.sourceFiles).toContain(file);
      expect(excludedPaths.has(file)).toBe(false);
    }
  });

  it("discovers all 4 golden reports cleanly when explicitly passed via reportPaths glob", () => {
    const result = detectWorkspace(FIXTURE_DIR, {
      reportPaths: ["golden-reports/*"],
    });

    expect(result.warnings).toEqual([]);
    expect(result.reports).toHaveLength(4);

    const byRel = new Map(result.reports.map((r) => [r.relativePath, r]));
    expect(byRel.get("golden-reports/coverage-final.json")).toMatchObject({
      format: "istanbul-json",
      ecosystem: "node-ts",
    });
    expect(byRel.get("golden-reports/lcov.info")).toMatchObject({
      format: "lcov",
      ecosystem: "node-ts",
    });
    expect(byRel.get("golden-reports/coverage.cobertura.xml")).toMatchObject({
      format: "cobertura-xml",
      ecosystem: "dotnet",
    });
    expect(byRel.get("golden-reports/coverage.json")).toMatchObject({
      format: "coverlet-json",
      ecosystem: "dotnet",
    });

    for (const report of result.reports) {
      expect(report.mtimeMs).toBeGreaterThan(0);
      expect(report.sizeBytes).toBeGreaterThan(0);
    }
  });

  it("discovers golden reports when directory path is passed directly", () => {
    const result = detectWorkspace(FIXTURE_DIR, {
      reportPaths: ["golden-reports"],
    });
    expect(result.reports.map((r) => r.format).sort()).toEqual([
      "cobertura-xml",
      "coverlet-json",
      "istanbul-json",
      "lcov",
    ]);
  });

  it("records a warning when an explicit reportPath matches no files", () => {
    const result = detectWorkspace(FIXTURE_DIR, {
      reportPaths: ["does-not-exist/coverage.json"],
    });
    expect(result.reports).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain("does-not-exist/coverage.json");
  });
});

describe("detectWorkspace standard report discovery & dir skipping", () => {
  it("auto-discovers standard coverage/ and TestResults/ reports and skips build/vendor dirs", () => {
    const root = makeTempDir("ata-detector-");

    // Node/TS project with standard coverage artifacts
    mkdirSync(path.join(root, "web/src"), { recursive: true });
    mkdirSync(path.join(root, "web/coverage"), { recursive: true });
    mkdirSync(path.join(root, "web/node_modules/fake-pkg"), { recursive: true });
    mkdirSync(path.join(root, "web/dist"), { recursive: true });
    writeFileSync(path.join(root, "web/package.json"), JSON.stringify({ name: "@acme/web" }));
    writeFileSync(path.join(root, "web/src/app.ts"), "export const run = () => 1;\n");
    writeFileSync(path.join(root, "web/node_modules/fake-pkg/package.json"), "{}");
    writeFileSync(path.join(root, "web/node_modules/fake-pkg/index.js"), "module.exports = 1;\n");
    writeFileSync(path.join(root, "web/dist/app.js"), "export const run = () => 1;\n");
    writeFileSync(
      path.join(root, "web/coverage/coverage-final.json"),
      JSON.stringify({
        "/app/web/src/app.ts": { statementMap: {}, fnMap: {}, branchMap: {}, s: {}, f: {}, b: {} },
      }),
    );
    writeFileSync(
      path.join(root, "web/coverage/lcov.info"),
      "TN:\nSF:src/app.ts\nDA:1,1\nend_of_record\n",
    );
    writeFileSync(
      path.join(root, "web/coverage/cobertura-coverage.xml"),
      `<coverage><packages><package name="web"><classes><class filename="src/app.ts" /></classes></package></packages></coverage>`,
    );

    // .NET project with TestResults artifacts
    mkdirSync(path.join(root, "api/TestResults/guid-1"), { recursive: true });
    mkdirSync(path.join(root, "api/bin/Debug"), { recursive: true });
    mkdirSync(path.join(root, "api/obj/Debug"), { recursive: true });
    writeFileSync(path.join(root, "api/Api.csproj"), '<Project Sdk="Microsoft.NET.Sdk" />');
    writeFileSync(
      path.join(root, "api/Service.cs"),
      "public class Service { public int Run() => 42; }\n",
    );
    writeFileSync(path.join(root, "api/obj/Debug/Generated.cs"), "public class Gen { }\n");
    writeFileSync(path.join(root, "api/bin/Debug/Bin.cs"), "public class Bin { }\n");
    writeFileSync(
      path.join(root, "api/TestResults/guid-1/coverage.cobertura.xml"),
      `<coverage><packages><package name="Api"><classes><class filename="Service.cs" /></classes></package></packages></coverage>`,
    );
    writeFileSync(
      path.join(root, "api/TestResults/guid-1/coverage.json"),
      JSON.stringify({ "Api.dll": {} }),
    );

    const result = detectWorkspace(root);

    expect(result.ecosystems).toEqual(["dotnet", "node-ts"]);
    expect(result.projects.map((p) => p.name).sort()).toEqual(["@acme/web", "Api"]);
    expect(result.sourceFiles).toEqual(["api/Service.cs", "web/src/app.ts"]);
    expect(result.reports.map((r) => r.relativePath)).toEqual([
      "api/TestResults/guid-1/coverage.cobertura.xml",
      "api/TestResults/guid-1/coverage.json",
      "web/coverage/cobertura-coverage.xml",
      "web/coverage/coverage-final.json",
      "web/coverage/lcov.info",
    ]);

    const byPath = new Map(result.reports.map((r) => [r.relativePath, r]));
    expect(byPath.get("web/coverage/cobertura-coverage.xml")?.ecosystem).toBe("node-ts");
    expect(byPath.get("api/TestResults/guid-1/coverage.cobertura.xml")?.ecosystem).toBe("dotnet");
  });
});

describe("detectReportFormat & detectReportEcosystem", () => {
  it("distinguishes Istanbul vs Coverlet JSON and returns null for invalid/unknown files", () => {
    const istanbul = JSON.stringify({
      "/repo/a.ts": { statementMap: {}, fnMap: {}, branchMap: {} },
    });
    expect(detectReportFormat("report.json", istanbul)).toBe("istanbul-json");
    expect(detectReportEcosystem("report.json", "istanbul-json", istanbul)).toBe("node-ts");

    const coverlet = JSON.stringify({
      "MyApp.dll": {
        "/repo/A.cs": { MyClass: { "System.Void M()": { Lines: {}, Branches: [] } } },
      },
    });
    expect(detectReportFormat("results.json", coverlet)).toBe("coverlet-json");
    expect(detectReportEcosystem("results.json", "coverlet-json", coverlet)).toBe("dotnet");

    expect(detectReportFormat("random.json", '{"hello":"world"}')).toBeNull();
    expect(detectReportFormat("broken.json", "{not valid json")).toBeNull();
    expect(detectReportFormat("notes.txt", "hello")).toBeNull();
  });

  it("detects Cobertura ecosystem from XML filenames", () => {
    const tsXml = `<coverage><packages><package name="app"><classes><class filename="src/a.ts" /></classes></package></packages></coverage>`;
    const csXml = `<coverage><packages><package name="App"><classes><class filename="Order.cs" /></classes></package></packages></coverage>`;

    expect(detectReportFormat("report.xml", tsXml)).toBe("cobertura-xml");
    expect(detectReportEcosystem("report.xml", "cobertura-xml", tsXml)).toBe("node-ts");
    expect(detectReportEcosystem("report.xml", "cobertura-xml", csXml)).toBe("dotnet");
  });
});

describe("detectWorkspace nested testing projects and coverage folders", () => {
  it("discovers nested test projects, marks isTestProject, and finds nested coverage/TestResults", () => {
    const root = makeTempDir("ata-detector-nested-");

    // Node/TS app with nested tests/package.json and nested coverage/
    mkdirSync(path.join(root, "services/web/src"), { recursive: true });
    mkdirSync(path.join(root, "services/web/tests/coverage/lcov-report"), { recursive: true });
    mkdirSync(path.join(root, "services/web/coverage/unit"), { recursive: true });
    writeFileSync(
      path.join(root, "services/web/package.json"),
      JSON.stringify({ name: "@acme/web" }),
    );
    writeFileSync(path.join(root, "services/web/src/orders.ts"), "export const ok = true;\n");
    writeFileSync(
      path.join(root, "services/web/tests/package.json"),
      JSON.stringify({ name: "@acme/web-tests", private: true }),
    );
    writeFileSync(
      path.join(root, "services/web/tests/orders.test.ts"),
      "import { it, expect } from 'vitest';\nit('ok', () => expect(true).toBe(true));\n",
    );
    writeFileSync(
      path.join(root, "services/web/tests/coverage/lcov.info"),
      "TN:\nSF:../src/orders.ts\nDA:1,1\nend_of_record\n",
    );
    writeFileSync(
      path.join(root, "services/web/tests/coverage/lcov-report/index.js"),
      "console.log('html report asset');\n",
    );
    writeFileSync(
      path.join(root, "services/web/coverage/unit/coverage-final.json"),
      JSON.stringify({
        "/ci/services/web/src/orders.ts": {
          statementMap: {},
          fnMap: {},
          branchMap: {},
          s: {},
          f: {},
          b: {},
        },
      }),
    );

    // .NET service with nested test project and TestResults inside a non-manifest folder
    mkdirSync(path.join(root, "services/api/src/Api"), { recursive: true });
    mkdirSync(path.join(root, "services/api/tests/Api.UnitTests/TestResults/run-1"), {
      recursive: true,
    });
    writeFileSync(path.join(root, "services/api/Api.sln"), "");
    writeFileSync(
      path.join(root, "services/api/src/Api/Api.csproj"),
      '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    );
    writeFileSync(path.join(root, "services/api/src/Api/Order.cs"), "public class Order { }\n");
    writeFileSync(
      path.join(root, "services/api/tests/Api.UnitTests/Api.UnitTests.csproj"),
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup></Project>',
    );
    writeFileSync(
      path.join(root, "services/api/tests/Api.UnitTests/OrderTests.cs"),
      "public class OrderTests { }\n",
    );
    writeFileSync(
      path.join(root, "services/api/tests/Api.UnitTests/TestResults/run-1/api.cobertura.xml"),
      `<coverage><packages><package name="Api"><classes><class filename="Order.cs" /></classes></package></packages></coverage>`,
    );

    // Also include a non-manifest tests/coverage directory at root
    mkdirSync(path.join(root, "tests/coverage"), { recursive: true });
    writeFileSync(
      path.join(root, "tests/coverage/lcov.info"),
      "TN:\nSF:services/web/src/orders.ts\nDA:1,1\nend_of_record\n",
    );

    const result = detectWorkspace(root);

    const webProj = result.projects.find((p) => p.path === "services/web");
    const webTestsProj = result.projects.find((p) => p.path === "services/web/tests");
    const apiSln = result.projects.find((p) => p.path === "services/api");
    const apiProd = result.projects.find((p) => p.path === "services/api/src/Api");
    const apiTests = result.projects.find((p) => p.path === "services/api/tests/Api.UnitTests");

    expect(webProj?.isTestProject).toBeUndefined();
    expect(webTestsProj?.isTestProject).toBe(true);
    expect(apiSln?.isTestProject).toBeUndefined();
    expect(apiProd?.isTestProject).toBeUndefined();
    expect(apiTests?.isTestProject).toBe(true);

    // HTML report assets inside lcov-report must never leak into sourceFiles.
    expect(result.sourceFiles).not.toContain("services/web/tests/coverage/lcov-report/index.js");

    expect(result.reports.map((r) => r.relativePath)).toEqual([
      "services/api/tests/Api.UnitTests/TestResults/run-1/api.cobertura.xml",
      "services/web/coverage/unit/coverage-final.json",
      "services/web/tests/coverage/lcov.info",
      "tests/coverage/lcov.info",
    ]);
  });
});
