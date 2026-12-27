import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeWorkspace } from "../analyzer.js";

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
}

describe("analyzeWorkspace nested testing projects end-to-end", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("reconciles nested coverage reports, links tests, and reports zero false-positive setup gaps", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "ata-nested-e2e-"));
    tempDirs.push(root);

    writeFiles(root, {
      // Nested Node/TS project with standalone tests/package.json and nested tests/coverage/lcov.info
      "app/package.json": JSON.stringify({ name: "@acme/app" }),
      "app/src/orders.ts": [
        "export function calculateTotal(price: number, qty: number): number {",
        "  if (qty <= 0) {",
        "    throw new Error('Invalid qty');",
        "  }",
        "  return price * qty;",
        "}",
        "",
      ].join("\n"),
      "app/tests/package.json": JSON.stringify({
        name: "@acme/app-tests",
        private: true,
        scripts: {
          test: "vitest run",
          "test:coverage": "vitest run --coverage",
        },
        devDependencies: {
          vitest: "^3.2.7",
          "@vitest/coverage-v8": "^3.2.7",
        },
      }),
      "app/tests/orders.test.ts": [
        "import { expect, it } from 'vitest';",
        "import { calculateTotal } from '../src/orders.js';",
        "it('calculates total', () => expect(calculateTotal(10, 2)).toBe(20));",
        "",
      ].join("\n"),
      "app/tests/coverage/lcov.info": [
        "TN:",
        "SF:../src/orders.ts",
        "DA:1,1",
        "DA:2,1",
        "DA:3,0",
        "DA:5,1",
        "BRDA:2,0,0,0",
        "BRDA:2,0,1,1",
        "end_of_record",
        "",
      ].join("\n"),

      // Nested .NET solution with cross-directory test project + TestResults
      "services/api/Api.sln": [
        'Project("{FAE04EC0-301F-11D3-BF4B-00C04F79EFBC}") = "Api", "src\\Api\\Api.csproj", "{11111111-1111-1111-1111-111111111111}"',
        "EndProject",
      ].join("\n"),
      "services/api/src/Api/Api.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk.Web">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>",
        "</Project>",
      ].join("\n"),
      "services/api/src/Api/OrderService.cs": [
        "namespace Api;",
        "public class OrderService",
        "{",
        "    public int Compute(int x)",
        "    {",
        '        if (x < 0) throw new ArgumentException("neg");',
        "        return x * 2;",
        "    }",
        "}",
        "",
      ].join("\n"),
      "tests/Api.Tests/Api.Tests.csproj": [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        "  <ItemGroup>",
        '    <PackageReference Include="coverlet.collector" Version="6.0.4" />',
        '    <PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.12.0" />',
        '    <PackageReference Include="xunit" Version="2.9.3" />',
        '    <ProjectReference Include="..\\..\\services\\api\\src\\Api\\Api.csproj" />',
        "  </ItemGroup>",
        "</Project>",
      ].join("\n"),
      "tests/Api.Tests/OrderServiceTests.cs": [
        "using Api;",
        "namespace Api.Tests;",
        "public class OrderServiceTests",
        "{",
        "    public void Computes() { var svc = new OrderService(); _ = svc.Compute(2); }",
        "}",
        "",
      ].join("\n"),
      "tests/Api.Tests/TestResults/r1/coverage.cobertura.xml": [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<coverage line-rate="0.75" branch-rate="0.5" version="1.9" timestamp="1700000000">',
        "  <sources><source></source></sources>",
        "  <packages>",
        '    <package name="Api" line-rate="0.75" branch-rate="0.5" complexity="2">',
        "      <classes>",
        '        <class name="Api.OrderService" filename="services/api/src/Api/OrderService.cs" line-rate="0.75" branch-rate="0.5" complexity="2">',
        "          <methods>",
        '            <method name="Compute" signature="(System.Int32)" line-rate="0.75" branch-rate="0.5" complexity="2">',
        "              <lines>",
        '                <line number="5" hits="1" branch="false" />',
        '                <line number="6" hits="1" branch="true" condition-coverage="50% (1/2)" />',
        '                <line number="7" hits="1" branch="false" />',
        "              </lines>",
        "            </method>",
        "          </methods>",
        "          <lines>",
        '            <line number="5" hits="1" branch="false" />',
        '            <line number="6" hits="1" branch="true" condition-coverage="50% (1/2)" />',
        '            <line number="7" hits="1" branch="false" />',
        "          </lines>",
        "        </class>",
        "      </classes>",
        "    </package>",
        "  </packages>",
        "</coverage>",
        "",
      ].join("\n"),
    });

    const analysis = await analyzeWorkspace(root);

    expect(analysis.testingSetupGaps).toEqual([]);
    expect(analysis.ecosystems).toEqual(["dotnet", "node-ts"]);

    const ordersFile = analysis.files.find((f) => f.path === "app/src/orders.ts");
    expect(ordersFile).toBeDefined();
    expect(ordersFile?.linkedTestFiles).toEqual(["app/tests/orders.test.ts"]);
    expect(ordersFile?.uncoveredLines).toContain(3);

    const csFile = analysis.files.find((f) => f.path === "services/api/src/Api/OrderService.cs");
    expect(csFile).toBeDefined();
    expect(csFile?.linkedTestFiles).toEqual(["tests/Api.Tests/OrderServiceTests.cs"]);
  }, 30_000);
});
