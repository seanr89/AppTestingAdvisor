import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectWorkspace } from "../detector.js";
import { detectTestingSetupGaps } from "../testing-setup-detector.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
}

function analyzeSetup(rootDir: string, reportPaths?: string[]) {
  const detection = detectWorkspace(rootDir, reportPaths ? { reportPaths } : undefined);
  return detectTestingSetupGaps({
    workspacePath: detection.workspacePath,
    projects: detection.projects,
    sourceFiles: detection.sourceFiles,
    excludedFiles: detection.excludedFiles,
    reports: detection.reports,
  });
}

describe("detectTestingSetupGaps", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-setup-gaps-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("produces zero false positives on fixtures/polyglot-sample", () => {
    const gaps = analyzeSetup(FIXTURE_DIR, ["golden-reports/*"]);
    expect(gaps).toEqual([]);
  });

  it("flags Node/TS project with missing test script, runner, test files, and coverage config", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "bare-ts-app",
        scripts: { build: "tsc" },
        devDependencies: { typescript: "^5.8.0" },
      }),
      "src/index.ts": "export function hello() { return 'hi'; }\n",
    });

    const gaps = analyzeSetup(tempDir);
    expect(gaps.map((g) => g.category)).toEqual([
      "missing-test-files",
      "missing-test-runner",
      "missing-test-script",
      "missing-coverage-config",
    ]);
    expect(gaps.every((g) => g.ecosystem === "node-ts")).toBe(true);
    expect(gaps.every((g) => g.projectPath === ".")).toBe(true);
  });

  it("flags npm default placeholder test script", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "placeholder-app",
        scripts: {
          test: 'echo "Error: no test specified" && exit 1',
        },
      }),
      "src/service.ts": "export const value = 1;\n",
    });

    const gaps = analyzeSetup(tempDir);
    const placeholder = gaps.find((g) => g.category === "placeholder-test-script");
    expect(placeholder).toBeDefined();
    expect(placeholder?.severity).toBe("high");
    expect(placeholder?.message).toContain("Error: no test specified");
    expect(gaps.some((g) => g.category === "missing-test-script")).toBe(false);
  });

  it("returns zero gaps for a healthy Node/TS project", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "healthy-ts-app",
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.0.0",
          "@vitest/coverage-v8": "^3.0.0",
        },
      }),
      "src/math.ts": "export function add(a: number, b: number) { return a + b; }\n",
      "src/math.test.ts":
        "import { expect, it } from 'vitest';\nit('adds', () => expect(1+1).toBe(2));\n",
    });

    expect(analyzeSetup(tempDir)).toEqual([]);
  });

  it("inherits root devDependencies and scripts in a monorepo without flagging the container for missing test files", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "mono-root",
        private: true,
        workspaces: ["packages/*"],
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.0.0",
          "@vitest/coverage-v8": "^3.0.0",
        },
      }),
      "packages/pkg-a/package.json": JSON.stringify({
        name: "@mono/pkg-a",
        scripts: {
          test: "vitest run",
        },
      }),
      "packages/pkg-a/src/calc.ts": "export const double = (n: number) => n * 2;\n",
      "packages/pkg-a/src/calc.test.ts":
        "import { it, expect } from 'vitest';\nit('works', () => expect(2).toBe(2));\n",
    });

    expect(analyzeSetup(tempDir)).toEqual([]);
  });

  it("flags .NET solution without a test project", () => {
    writeFiles(tempDir, {
      "MyApi.sln": "",
      "src/MyApi/MyApi.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "</Project>",
      ].join("\n"),
      "src/MyApi/Program.cs": 'Console.WriteLine("hi");\n',
    });

    const gaps = analyzeSetup(tempDir);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.category).toBe("missing-dotnet-test-project");
    expect(gaps[0]?.ecosystem).toBe("dotnet");
    expect(gaps[0]?.severity).toBe("high");
    expect(gaps[0]?.projectPath).toBe(".");
  });

  it("flags .NET solution with a test project missing a coverage collector", () => {
    writeFiles(tempDir, {
      "MyApi.sln": "",
      "src/MyApi/MyApi.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "</Project>",
      ].join("\n"),
      "tests/MyApi.Tests/MyApi.Tests.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        "  <ItemGroup>",
        '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />',
        '    <PackageReference Include="xunit" Version="2.9.3" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    });

    const gaps = analyzeSetup(tempDir);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.category).toBe("missing-dotnet-coverage-collector");
    expect(gaps[0]?.ecosystem).toBe("dotnet");
    expect(gaps[0]?.severity).toBe("medium");
  });

  it("returns zero gaps for a healthy .NET solution with xUnit and Coverlet", () => {
    writeFiles(tempDir, {
      "MyApi.sln": "",
      "src/MyApi/MyApi.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "</Project>",
      ].join("\n"),
      "tests/MyApi.Tests/MyApi.Tests.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        "  <ItemGroup>",
        '    <PackageReference Include="coverlet.collector" Version="6.0.4" />',
        '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />',
        '    <PackageReference Include="xunit" Version="2.9.3" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    });

    expect(analyzeSetup(tempDir)).toEqual([]);
  });

  it("flags CI workflows that do not run automated tests and clears when tests run", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "ci-app",
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.0.0",
          "@vitest/coverage-v8": "^3.0.0",
        },
      }),
      "src/app.ts": "export const ok = true;\n",
      "src/app.test.ts":
        "import { it, expect } from 'vitest';\nit('ok', () => expect(true).toBe(true));\n",
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  build:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: pnpm build",
      ].join("\n"),
    });

    const missingCi = analyzeSetup(tempDir);
    expect(missingCi).toHaveLength(1);
    expect(missingCi[0]?.category).toBe("missing-ci-test-step");
    expect(missingCi[0]?.severity).toBe("low");
    expect(missingCi[0]?.projectPath).toBe(".github/workflows");

    writeFiles(tempDir, {
      ".github/workflows/ci.yml": [
        "name: CI",
        "on: [push]",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    steps:",
        "      - run: pnpm test",
      ].join("\n"),
    });

    expect(analyzeSetup(tempDir)).toEqual([]);
  });
});
