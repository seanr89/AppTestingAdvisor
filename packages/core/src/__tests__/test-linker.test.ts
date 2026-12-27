import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { isTestFile, linkTestFiles } from "../test-linker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const FIXTURE_DIR = path.join(REPO_ROOT, "fixtures/polyglot-sample");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFile(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("isTestFile", () => {
  it("recognizes supported Node/TS and .NET test file conventions", () => {
    expect(isTestFile("src/foo.test.ts")).toBe(true);
    expect(isTestFile("src/foo.spec.tsx")).toBe(true);
    expect(isTestFile("src/foo.test.js")).toBe(true);
    expect(isTestFile("src/foo.spec.jsx")).toBe(true);
    expect(isTestFile("src/foo.test.mjs")).toBe(true);
    expect(isTestFile("src/foo.spec.cjs")).toBe(true);
    expect(isTestFile("packages/core/src/__tests__/helper.ts")).toBe(true);
    expect(isTestFile("__tests__/smoke.js")).toBe(true);
    expect(isTestFile("tests/OrderServiceTests.cs")).toBe(true);
    expect(isTestFile("tests/OrderServiceTest.cs")).toBe(true);
    expect(isTestFile("tests/OrderServiceSpecs.cs")).toBe(true);
    expect(isTestFile("dotnet-api/tests/DotNetApi.Tests/TestHelpers.cs")).toBe(true);
    expect(isTestFile("dotnet-api\\tests\\DotNetApi.Tests\\OrderProcessorTests.cs")).toBe(true);
    expect(isTestFile("src/helper.test.mts")).toBe(true);
    expect(isTestFile("src/helper.spec.cts")).toBe(true);
    expect(isTestFile("app/tests/unit/calc.ts")).toBe(true);
    expect(isTestFile("app/spec/pricing.ts")).toBe(true);
    expect(isTestFile("app/e2e/checkout.ts")).toBe(true);
    expect(isTestFile("services/api/tests/unit/Api.UnitTests/OrderHelper.cs")).toBe(true);
    expect(isTestFile("services/api/tests/Api.IntegrationTests/Fixture.cs")).toBe(true);
  });

  it("rejects regular production source files", () => {
    expect(isTestFile("src/payment-client.ts")).toBe(false);
    expect(isTestFile("src/testing-utils.ts")).toBe(false);
    expect(isTestFile("dotnet-api/src/DotNetApi/OrdersController.cs")).toBe(false);
    expect(isTestFile("dotnet-api/src/DotNetApi/OrderProcessor.cs")).toBe(false);
    expect(isTestFile("dotnet-api/src/DotNetApi/Latest.cs")).toBe(false);
    expect(isTestFile("dotnet-api/src/DotNetApi/Contests.cs")).toBe(false);
    expect(isTestFile("tests/README.md")).toBe(false);
    expect(isTestFile("")).toBe(false);
  });
});

describe("linkTestFiles on fixtures/polyglot-sample", () => {
  it("links sibling/convention tests and leaves untested entrypoints empty", () => {
    const sourceFiles = [
      "ts-app/src/payment-client.ts",
      "ts-app/src/discount-policy.ts",
      "ts-app/src/eligibility.ts",
      "ts-app/src/pricing-engine.ts",
      "ts-app/src/admin-route.ts",
      "dotnet-api/src/DotNetApi/OrderProcessor.cs",
      "dotnet-api/src/DotNetApi/DiscountCalculator.cs",
      "dotnet-api/src/DotNetApi/EligibilityService.cs",
      "dotnet-api/src/DotNetApi/PricingEngine.cs",
      "dotnet-api/src/DotNetApi/OrdersController.cs",
    ];

    const allTestFiles = [
      "ts-app/tests/payment-client.test.ts",
      "ts-app/tests/discount-policy.test.ts",
      "ts-app/tests/eligibility.test.ts",
      "ts-app/tests/pricing-engine.test.ts",
      "dotnet-api/tests/DotNetApi.Tests/OrderProcessorTests.cs",
      "dotnet-api/tests/DotNetApi.Tests/DiscountCalculatorTests.cs",
      "dotnet-api/tests/DotNetApi.Tests/EligibilityServiceTests.cs",
      "dotnet-api/tests/DotNetApi.Tests/PricingEngineTests.cs",
    ];

    const links = linkTestFiles(FIXTURE_DIR, sourceFiles, allTestFiles);

    expect(links.get("ts-app/src/payment-client.ts")).toEqual([
      "ts-app/tests/payment-client.test.ts",
    ]);
    expect(links.get("ts-app/src/discount-policy.ts")).toEqual([
      "ts-app/tests/discount-policy.test.ts",
    ]);
    expect(links.get("ts-app/src/eligibility.ts")).toEqual(["ts-app/tests/eligibility.test.ts"]);
    expect(links.get("ts-app/src/pricing-engine.ts")).toEqual([
      "ts-app/tests/pricing-engine.test.ts",
    ]);
    expect(links.get("ts-app/src/admin-route.ts")).toEqual([]);

    expect(links.get("dotnet-api/src/DotNetApi/OrderProcessor.cs")).toEqual([
      "dotnet-api/tests/DotNetApi.Tests/OrderProcessorTests.cs",
    ]);
    expect(links.get("dotnet-api/src/DotNetApi/DiscountCalculator.cs")).toEqual([
      "dotnet-api/tests/DotNetApi.Tests/DiscountCalculatorTests.cs",
    ]);
    expect(links.get("dotnet-api/src/DotNetApi/EligibilityService.cs")).toEqual([
      "dotnet-api/tests/DotNetApi.Tests/EligibilityServiceTests.cs",
    ]);
    expect(links.get("dotnet-api/src/DotNetApi/PricingEngine.cs")).toEqual([
      "dotnet-api/tests/DotNetApi.Tests/PricingEngineTests.cs",
    ]);
    expect(links.get("dotnet-api/src/DotNetApi/OrdersController.cs")).toEqual([]);
  });
});

describe("linkTestFiles static import and symbol scanning", () => {
  it("links cross-folder JS/TS and C# integration tests and skips type-only/comment mentions", () => {
    const root = makeTempDir("ata-test-linker-");

    writeFixtureFile(
      root,
      "ts-app/src/payment-client.ts",
      "export async function processPayment(amount: number) { return amount; }\n",
    );
    writeFixtureFile(
      root,
      "ts-app/src/types-helper.ts",
      "export interface PaymentShape { id: string; }\n",
    );
    writeFixtureFile(
      root,
      "ts-app/src/untested.ts",
      "export function neverTested() { return 42; }\n",
    );
    writeFixtureFile(
      root,
      "ts-app/tests/checkout-integration.test.ts",
      [
        "import type { PaymentShape } from '../src/types-helper.js';",
        "import { processPayment } from '../src/payment-client.js';",
        "// vi.mock('../src/untested.js')",
        "export const run = (s: PaymentShape) => processPayment(s.id.length);",
      ].join("\n"),
    );
    writeFixtureFile(
      root,
      "ts-app/src/__tests__/payment-client.spec.ts",
      "import { describe, it } from 'vitest';\n",
    );

    writeFixtureFile(
      root,
      "dotnet-api/src/DotNetApi/OrdersController.cs",
      [
        "namespace DotNetApi;",
        "public sealed class OrdersController",
        "{",
        "    public string ArchiveOrder(string id) => id;",
        "}",
      ].join("\n"),
    );
    writeFixtureFile(
      root,
      "dotnet-api/src/DotNetApi/ReportsController.cs",
      [
        "namespace DotNetApi;",
        "public sealed class ReportsController",
        "{",
        '    public string GetReport() => "ok";',
        "}",
      ].join("\n"),
    );
    writeFixtureFile(
      root,
      "dotnet-api/tests/DotNetApi.Tests/OrderApiTests.cs",
      [
        "using DotNetApi;",
        "namespace DotNetApi.Tests;",
        "public sealed class OrderApiTests",
        "{",
        "    // TODO: cover ReportsController later",
        "    public void ArchivesOrder()",
        "    {",
        "        var controller = new OrdersController();",
        '        _ = controller.ArchiveOrder("ord-1");',
        "    }",
        "}",
      ].join("\n"),
    );

    const links = linkTestFiles(
      root,
      [
        "ts-app/src/payment-client.ts",
        "ts-app/src/types-helper.ts",
        "ts-app/src/untested.ts",
        "dotnet-api/src/DotNetApi/OrdersController.cs",
        "dotnet-api/src/DotNetApi/ReportsController.cs",
      ],
      [
        "ts-app/tests/checkout-integration.test.ts",
        "ts-app/src/__tests__/payment-client.spec.ts",
        "ts-app/tests/checkout-integration.test.ts",
        "dotnet-api/tests/DotNetApi.Tests/OrderApiTests.cs",
      ],
    );

    // Sorted, deduplicated, combines naming + static import link.
    expect(links.get("ts-app/src/payment-client.ts")).toEqual([
      "ts-app/src/__tests__/payment-client.spec.ts",
      "ts-app/tests/checkout-integration.test.ts",
    ]);
    // Pure `import type` and comment mentions must NOT create false links.
    expect(links.get("ts-app/src/types-helper.ts")).toEqual([]);
    expect(links.get("ts-app/src/untested.ts")).toEqual([]);

    // C# integration test links OrdersController but ignores comment mention of ReportsController.
    expect(links.get("dotnet-api/src/DotNetApi/OrdersController.cs")).toEqual([
      "dotnet-api/tests/DotNetApi.Tests/OrderApiTests.cs",
    ]);
    expect(links.get("dotnet-api/src/DotNetApi/ReportsController.cs")).toEqual([]);
  });

  it("supports alias imports and non-relative named exports within the same subproject", () => {
    const root = makeTempDir("ata-test-linker-alias-");

    writeFixtureFile(
      root,
      "app-a/src/services/billing-client.ts",
      "export function chargeSubscription() { return true; }\n",
    );
    writeFixtureFile(
      root,
      "app-a/src/index.ts",
      "export { chargeSubscription } from './services/billing-client.js';\n",
    );
    writeFixtureFile(
      root,
      "app-a/tests/billing-flow.test.ts",
      ["import { chargeSubscription } from '@/index.js';", "chargeSubscription();"].join("\n"),
    );

    const links = linkTestFiles(
      root,
      ["app-a/src/services/billing-client.ts", "app-a/src/index.ts"],
      ["app-a/tests/billing-flow.test.ts"],
    );

    expect(links.get("app-a/src/services/billing-client.ts")).toEqual([
      "app-a/tests/billing-flow.test.ts",
    ]);
  });

  it("avoids cross-subproject false naming matches for generic and distinct C# project names", () => {
    const root = makeTempDir("ata-test-linker-subproj-");

    const links = linkTestFiles(
      root,
      [
        "app-a/src/utils.ts",
        "app-b/src/utils.ts",
        "dotnet/src/AppA/OrderService.cs",
        "dotnet/src/AppB/OrderService.cs",
      ],
      ["app-a/tests/utils.test.ts", "dotnet/tests/AppA.Tests/OrderServiceTests.cs"],
    );

    expect(links.get("app-a/src/utils.ts")).toEqual(["app-a/tests/utils.test.ts"]);
    expect(links.get("app-b/src/utils.ts")).toEqual([]);
    expect(links.get("dotnet/src/AppA/OrderService.cs")).toEqual([
      "dotnet/tests/AppA.Tests/OrderServiceTests.cs",
    ]);
    expect(links.get("dotnet/src/AppB/OrderService.cs")).toEqual([]);
  });

  it("links nested JS/TS test folders, sibling test packages, and workspace package imports", () => {
    const root = makeTempDir("ata-test-linker-nested-ts-");

    writeFixtureFile(root, "packages/api/package.json", JSON.stringify({ name: "@acme/api" }));
    writeFixtureFile(
      root,
      "packages/api/src/orders.ts",
      "export function submitOrder(id: string) { return id; }\n",
    );
    writeFixtureFile(
      root,
      "packages/api/src/utils.ts",
      "export function formatCode(v: string) { return v; }\n",
    );
    writeFixtureFile(
      root,
      "packages/api/tests/unit/utils.test.ts",
      "import { it } from 'vitest';\n",
    );
    writeFixtureFile(
      root,
      "packages/api/tests/src/orders.test.ts",
      "import { it } from 'vitest';\n",
    );
    writeFixtureFile(
      root,
      "packages/api-tests/integration.test.ts",
      "import { submitOrder } from '@acme/api/orders';\nexport const r = () => submitOrder('1');\n",
    );
    writeFixtureFile(
      root,
      "packages/api-tests/entry.test.ts",
      "import { submitOrder } from '@acme/api';\nexport const r = () => submitOrder('2');\n",
    );

    const links = linkTestFiles(
      root,
      ["packages/api/src/orders.ts", "packages/api/src/utils.ts"],
      [
        "packages/api/tests/unit/utils.test.ts",
        "packages/api/tests/src/orders.test.ts",
        "packages/api-tests/integration.test.ts",
        "packages/api-tests/entry.test.ts",
      ],
    );

    expect(links.get("packages/api/src/utils.ts")).toEqual([
      "packages/api/tests/unit/utils.test.ts",
    ]);
    expect(links.get("packages/api/src/orders.ts")).toEqual([
      "packages/api-tests/entry.test.ts",
      "packages/api-tests/integration.test.ts",
      "packages/api/tests/src/orders.test.ts",
    ]);
  });

  it("links C# tests across directories using ProjectReference and isolates unrelated projects", () => {
    const root = makeTempDir("ata-test-linker-nested-cs-");

    writeFixtureFile(
      root,
      "services/alpha/src/Alpha/Alpha.csproj",
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    );
    writeFixtureFile(
      root,
      "services/alpha/src/Alpha/OrderService.cs",
      "namespace Alpha;\npublic class OrderService { }\n",
    );
    writeFixtureFile(
      root,
      "services/beta/src/Beta/Beta.csproj",
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
    );
    writeFixtureFile(
      root,
      "services/beta/src/Beta/OrderService.cs",
      "namespace Beta;\npublic class OrderService { }\n",
    );
    writeFixtureFile(
      root,
      "tests/unit/CustomAlpha.UnitTests/CustomAlpha.UnitTests.csproj",
      [
        '<Project Sdk="Microsoft.NET.Sdk">',
        "  <PropertyGroup><TargetFramework>net9.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup>",
        '  <ItemGroup><ProjectReference Include="..\\..\\..\\services\\alpha\\src\\Alpha\\Alpha.csproj" /></ItemGroup>',
        "</Project>",
      ].join("\n"),
    );
    writeFixtureFile(
      root,
      "tests/unit/CustomAlpha.UnitTests/OrderServiceTests.cs",
      "using Alpha;\npublic class OrderServiceTests { }\n",
    );

    const links = linkTestFiles(
      root,
      ["services/alpha/src/Alpha/OrderService.cs", "services/beta/src/Beta/OrderService.cs"],
      ["tests/unit/CustomAlpha.UnitTests/OrderServiceTests.cs"],
    );

    expect(links.get("services/alpha/src/Alpha/OrderService.cs")).toEqual([
      "tests/unit/CustomAlpha.UnitTests/OrderServiceTests.cs",
    ]);
    expect(links.get("services/beta/src/Beta/OrderService.cs")).toEqual([]);
  });
});
