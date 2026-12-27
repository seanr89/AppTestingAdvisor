import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectWorkspace } from "../detector.js";
import { configureTestingSetup, UnsafeSetupPathError } from "../testing-setup-configurator.js";
import { detectTestingSetupGaps } from "../testing-setup-detector.js";

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
}

function getGaps(rootDir: string) {
  const detection = detectWorkspace(rootDir);
  return detectTestingSetupGaps({
    workspacePath: detection.workspacePath,
    projects: detection.projects,
    sourceFiles: detection.sourceFiles,
    excludedFiles: detection.excludedFiles,
    reports: detection.reports,
  });
}

describe("configureTestingSetup", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-setup-config-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("rejects path traversal and absolute paths outside the workspace", () => {
    expect(() =>
      configureTestingSetup({
        workspacePath: tempDir,
        category: "missing-test-script",
        projectPath: "../outside",
      }),
    ).toThrow(UnsafeSetupPathError);

    expect(() =>
      configureTestingSetup({
        workspacePath: tempDir,
        category: "missing-test-script",
        projectPath: path.resolve(tempDir, "nested"),
      }),
    ).toThrow(UnsafeSetupPathError);
  });

  it("configures a missing/placeholder Node/TS test script, runner, test file, and coverage until 0 gaps remain", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "bare-app",
        scripts: {
          test: 'echo "Error: no test specified" && exit 1',
        },
        devDependencies: { typescript: "^5.8.0" },
      }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022" } }),
      "src/index.ts": "export const value = 1;\n",
    });

    expect(getGaps(tempDir).map((g) => g.category)).toContain("placeholder-test-script");

    const scriptResult = configureTestingSetup({
      workspacePath: tempDir,
      category: "placeholder-test-script",
      projectPath: ".",
      ecosystem: "node-ts",
    });
    expect(scriptResult.applied).toBe(true);
    expect(scriptResult.modifiedFiles).toEqual(["package.json"]);

    const filesResult = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-test-files",
      projectPath: ".",
      ecosystem: "node-ts",
    });
    expect(filesResult.applied).toBe(true);
    expect(filesResult.createdFiles).toEqual(["src/smoke.test.ts"]);
    expect(existsSync(path.join(tempDir, "src/smoke.test.ts"))).toBe(true);

    const covResult = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-coverage-config",
      projectPath: ".",
      ecosystem: "node-ts",
    });
    expect(covResult.applied).toBe(true);
    const pkg = JSON.parse(readFileSync(path.join(tempDir, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts.test).toBe("vitest run");
    expect(pkg.scripts["test:coverage"]).toBe("vitest run --coverage");
    expect(pkg.devDependencies.vitest).toBeDefined();
    expect(pkg.devDependencies["@vitest/coverage-v8"]).toBeDefined();

    expect(getGaps(tempDir)).toEqual([]);
  });

  it("configures missing-test-runner on a project without scripts or dependencies", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({ name: "no-runner" }),
      "src/index.js": "export const ok = true;\n",
    });

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-test-runner",
      projectPath: ".",
      ecosystem: "node-ts",
    });
    expect(result.applied).toBe(true);
    const pkg = JSON.parse(readFileSync(path.join(tempDir, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.devDependencies.vitest).toBeDefined();
    expect(pkg.scripts.test).toBe("vitest run");
    expect(getGaps(tempDir).some((g) => g.category === "missing-test-runner")).toBe(false);
    expect(getGaps(tempDir).some((g) => g.category === "missing-test-script")).toBe(false);
  });

  it("scaffolds a companion xUnit + Coverlet .NET test project and clears the gap", () => {
    writeFiles(tempDir, {
      "MyApi.sln": "",
      "src/MyApi/MyApi.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "</Project>",
      ].join("\n"),
      "src/MyApi/Program.cs": 'Console.WriteLine("hi");\n',
    });

    expect(getGaps(tempDir).map((g) => g.category)).toEqual(["missing-dotnet-test-project"]);

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-dotnet-test-project",
      projectPath: ".",
      ecosystem: "dotnet",
    });
    expect(result.applied).toBe(true);
    expect(result.createdFiles).toContain("tests/MyApi.Tests/MyApi.Tests.csproj");
    expect(result.createdFiles).toContain("tests/MyApi.Tests/SmokeTests.cs");
    expect(getGaps(tempDir)).toEqual([]);
  });

  it("adds coverlet.collector to an existing .NET test project and clears the gap", () => {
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

    expect(getGaps(tempDir).map((g) => g.category)).toEqual(["missing-dotnet-coverage-collector"]);

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-dotnet-coverage-collector",
      projectPath: ".",
      ecosystem: "dotnet",
    });
    expect(result.applied).toBe(true);
    expect(result.modifiedFiles).toEqual(["tests/MyApi.Tests/MyApi.Tests.csproj"]);
    expect(getGaps(tempDir)).toEqual([]);
  });

  it("creates a non-clobbering GitHub Actions test workflow and clears missing-ci-test-step", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "ci-app",
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.2.7",
          "@vitest/coverage-v8": "^3.2.7",
        },
      }),
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "src/app.ts": "export const ok = true;\n",
      "src/app.test.ts":
        "import { expect, it } from 'vitest';\nit('ok', () => expect(true).toBe(true));\n",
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

    expect(getGaps(tempDir).map((g) => g.category)).toEqual(["missing-ci-test-step"]);

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-ci-test-step",
      projectPath: ".github/workflows",
      detectedEcosystems: ["node-ts"],
    });
    expect(result.applied).toBe(true);
    expect(result.createdFiles).toEqual([".github/workflows/test.yml"]);
    const workflow = readFileSync(path.join(tempDir, ".github/workflows/test.yml"), "utf8");
    expect(workflow).toContain("pnpm test");
    expect(getGaps(tempDir)).toEqual([]);
  });

  it("scaffolds starter Node/TS test file into an existing nested tests/unit directory", () => {
    writeFiles(tempDir, {
      "package.json": JSON.stringify({
        name: "nested-test-dir-app",
        scripts: { test: "vitest run", "test:coverage": "vitest run --coverage" },
        devDependencies: { vitest: "^3.2.7", "@vitest/coverage-v8": "^3.2.7" },
      }),
      "tsconfig.json": "{}",
      "src/calc.ts": "export const calc = () => 1;\n",
      "tests/unit/.gitkeep": "",
    });

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-test-files",
      projectPath: ".",
      ecosystem: "node-ts",
    });

    expect(result.applied).toBe(true);
    expect(result.createdFiles).toEqual(["tests/unit/smoke.test.ts"]);
    expect(getGaps(tempDir)).toEqual([]);
  });

  it("respects an existing tests/ folder for .NET even without src/", () => {
    writeFiles(tempDir, {
      "MyApp.sln": "",
      "MyApp/MyApp.csproj":
        '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      "tests/.gitkeep": "",
    });

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-dotnet-test-project",
      projectPath: ".",
      ecosystem: "dotnet",
    });

    expect(result.applied).toBe(true);
    expect(result.createdFiles).toContain("tests/MyApp.Tests/MyApp.Tests.csproj");
    expect(getGaps(tempDir)).toEqual([]);
  });

  it("adds coverlet.collector to a cross-directory .NET test project referenced via ProjectReference", () => {
    writeFiles(tempDir, {
      "services/api/Api.sln": "",
      "services/api/src/Api/Api.csproj":
        '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      "tests/Api.Tests/Api.Tests.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        "  <ItemGroup>",
        '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />',
        '    <PackageReference Include="xunit" Version="2.9.3" />',
        '    <ProjectReference Include="..\\..\\services\\api\\src\\Api\\Api.csproj" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
    });

    expect(getGaps(tempDir).map((g) => g.category)).toEqual(["missing-dotnet-coverage-collector"]);

    const result = configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-dotnet-coverage-collector",
      projectPath: "services/api",
      ecosystem: "dotnet",
    });

    expect(result.applied).toBe(true);
    expect(result.modifiedFiles).toEqual(["tests/Api.Tests/Api.Tests.csproj"]);
    expect(getGaps(tempDir)).toEqual([]);
  });
});
