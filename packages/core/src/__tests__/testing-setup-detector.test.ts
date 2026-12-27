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

  it("recognizes Node/TS nested test folders, minimal tests/package.json, standalone companion tests, and sibling test packages", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "mono-nested",
        private: true,
        workspaces: ["packages/*"],
      }),
      // App 1: nested minimal `{ type: "module" }` package.json under tests/unit
      "packages/app-nested/package.json": JSON.stringify({
        name: "@mono/app-nested",
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.0.0",
          "@vitest/coverage-v8": "^3.0.0",
        },
      }),
      "packages/app-nested/src/calc.ts": "export const calc = (x: number) => x + 1;\n",
      "packages/app-nested/tests/package.json": JSON.stringify({ type: "module" }),
      "packages/app-nested/tests/unit/calc.test.ts":
        "import { calc } from '../../src/calc.js';\nexport const run = () => calc(1);\n",

      // App 2: standalone nested tests/package.json owning the runner and coverage
      "packages/app-companion/package.json": JSON.stringify({
        name: "@mono/app-companion",
      }),
      "packages/app-companion/src/orders.ts": "export const placeOrder = () => true;\n",
      "packages/app-companion/tests/package.json": JSON.stringify({
        name: "@mono/app-companion-tests",
        private: true,
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.0.0",
          "@vitest/coverage-v8": "^3.0.0",
        },
      }),
      "packages/app-companion/tests/orders.test.ts":
        "import { placeOrder } from '../src/orders.js';\nexport const run = () => placeOrder();\n",

      // App 3: sibling test package importing @mono/api
      "packages/api/package.json": JSON.stringify({
        name: "@mono/api",
        main: "src/index.ts",
      }),
      "packages/api/src/index.ts": "export const fetchData = () => 42;\n",
      "packages/api-tests/package.json": JSON.stringify({
        name: "@mono/api-tests",
        private: true,
        dependencies: { "@mono/api": "workspace:*" },
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.0.0",
          "@vitest/coverage-v8": "^3.0.0",
        },
      }),
      "packages/api-tests/api.test.ts":
        "import { fetchData } from '@mono/api';\nexport const run = () => fetchData();\n",

      // App 4: genuinely untested package MUST still be flagged
      "packages/untested/package.json": JSON.stringify({
        name: "@mono/untested",
        scripts: { build: "tsc" },
      }),
      "packages/untested/src/solo.ts": "export const solo = () => 0;\n",
    });

    const gaps = analyzeSetup(tempDir);
    const flaggedProjects = new Set(gaps.map((g) => g.projectPath));
    expect(flaggedProjects.has("packages/app-nested")).toBe(false);
    expect(flaggedProjects.has("packages/app-nested/tests")).toBe(false);
    expect(flaggedProjects.has("packages/app-companion")).toBe(false);
    expect(flaggedProjects.has("packages/app-companion/tests")).toBe(false);
    expect(flaggedProjects.has("packages/api")).toBe(false);
    expect(flaggedProjects.has("packages/api-tests")).toBe(false);
    expect(flaggedProjects.has("packages/untested")).toBe(true);
    expect(gaps.some((g) => g.id === "missing-test-files:packages/untested")).toBe(true);
  });

  it("targets companion test project for missing-coverage-config when companion owns the runner", () => {
    writeFiles(tempDir, {
      "app/package.json": JSON.stringify({ name: "my-app" }),
      "app/src/index.ts": "export const v = 1;\n",
      "app/tests/package.json": JSON.stringify({
        name: "my-app-tests",
        private: true,
        scripts: { test: "vitest run" },
        devDependencies: { vitest: "^3.0.0" },
      }),
      "app/tests/index.test.ts": "import { v } from '../src/index.js';\nexport const x = v;\n",
    });

    const gaps = analyzeSetup(tempDir);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]?.category).toBe("missing-coverage-config");
    expect(gaps[0]?.projectPath).toBe("app/tests");
  });

  it("associates cross-directory and transitive .NET ProjectReferences and ignores TestHelpers", () => {
    writeFiles(tempDir, {
      "services/api/Api.sln": [
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "src\\Api\\Api.csproj", "{11111111-1111-1111-1111-111111111111}"',
        "EndProject",
      ].join("\n"),
      "services/api/src/Api/Api.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "</Project>",
      ].join("\n"),
      "services/api/src/Api/Order.cs": "public class Order { }\n",
      "tests/TestHelpers/TestHelpers.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "  <ItemGroup>",
        '    <ProjectReference Include="..\\..\\services\\api\\src\\Api\\Api.csproj" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
      "tests/Api.UnitTests/Api.UnitTests.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        "  <ItemGroup>",
        '    <PackageReference Include="coverlet.collector" Version="6.0.4" />',
        '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />',
        '    <PackageReference Include="xunit" Version="2.9.3" />',
        '    <ProjectReference Include="..\\TestHelpers\\TestHelpers.csproj" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    });

    expect(analyzeSetup(tempDir)).toEqual([]);
  });

  it("handles multi-level services/api/src and services/api/tests without a .sln", () => {
    writeFiles(tempDir, {
      "services/api/src/Api/Api.csproj":
        '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      "services/api/tests/Api.UnitTests/Api.UnitTests.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        "  <ItemGroup>",
        '    <PackageReference Include="coverlet.collector" Version="6.0.4" />',
        '    <PackageReference Include="xunit" Version="2.9.3" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    });

    expect(analyzeSetup(tempDir)).toEqual([]);
  });
});
