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
  });

  it("rejects regular production source files", () => {
    expect(isTestFile("src/payment-client.ts")).toBe(false);
    expect(isTestFile("src/testing-utils.ts")).toBe(false);
    expect(isTestFile("dotnet-api/src/DotNetApi/OrdersController.cs")).toBe(false);
    expect(isTestFile("dotnet-api/src/DotNetApi/OrderProcessor.cs")).toBe(false);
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
});
