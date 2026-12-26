import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  analyzeCSharpFiles,
  checkDotNetAstAnalyzerAvailability,
  tryAnalyzeCSharpFiles,
} from "../roslyn-bridge.js";

const FIXTURE_SRC = resolve(
  import.meta.dirname,
  "../../../../fixtures/polyglot-sample/dotnet-api/src/DotNetApi",
);

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("roslyn-bridge", () => {
  it("detects dotnet CLI and compiled DotNetAstAnalyzer.dll", async () => {
    const availability = await checkDotNetAstAnalyzerAvailability();
    expect(availability.available).toBe(true);
    if (availability.available) {
      expect(availability.dllPath).toContain("DotNetAstAnalyzer.dll");
      expect(availability.dotnetVersion.length).toBeGreaterThan(0);
    }
  });

  it("extracts symbols, error paths, branches, and DTO flags from dotnet-api fixture files", async () => {
    const files = [
      resolve(FIXTURE_SRC, "OrderProcessor.cs"),
      resolve(FIXTURE_SRC, "DiscountCalculator.cs"),
      resolve(FIXTURE_SRC, "OrdersController.cs"),
      resolve(FIXTURE_SRC, "EligibilityService.cs"),
      resolve(FIXTURE_SRC, "PricingEngine.cs"),
      resolve(FIXTURE_SRC, "Models/OrderDto.cs"),
    ];

    const response = await analyzeCSharpFiles(files);
    expect(response.version).toBe("1");
    expect(response.errors).toEqual([]);
    expect(response.files).toHaveLength(files.length);

    const byName = (suffix: string) => {
      const match = response.files.find((f) => f.file.endsWith(suffix));
      expect(match).toBeDefined();
      return match;
    };

    // OrderProcessor.cs
    const orderProcessor = byName("OrderProcessor.cs");
    const processAsync = orderProcessor?.symbols.find((s) => s.name === "ProcessAsync");
    expect(processAsync).toMatchObject({
      kind: "method",
      visibility: "public",
      startLine: 19,
      endLine: 47,
    });
    const catchBlock = orderProcessor?.errorPaths.find(
      (ep) => ep.kind === "catch" && ep.exceptionType === "InvalidOperationException",
    );
    expect(catchBlock).toMatchObject({
      startLine: 43,
      endLine: 46,
    });
    expect(
      orderProcessor?.errorPaths.some((ep) => ep.kind === "guard" && ep.startLine === 25),
    ).toBe(true);

    // DiscountCalculator.cs
    const discount = byName("DiscountCalculator.cs");
    const nullish = discount?.branches.find((b) => b.kind === "nullish" && b.operator === "??");
    expect(nullish?.line).toBe(13);
    const switchBranch = discount?.branches.find((b) => b.kind === "switch");
    expect(switchBranch).toMatchObject({
      line: 14,
      endLine: 20,
      armCount: 4,
    });

    // OrdersController.cs
    const controller = byName("OrdersController.cs");
    const archive = controller?.symbols.find((s) => s.name === "ArchiveOrder");
    expect(archive).toMatchObject({
      kind: "endpoint",
      visibility: "public",
      isEndpoint: true,
      route: "DELETE /api/orders/{orderId}",
      startLine: 14,
      endLine: 29,
    });

    // EligibilityService.cs
    const eligibility = byName("EligibilityService.cs");
    expect(eligibility?.symbols.find((s) => s.name === "IsEligible")).toMatchObject({
      kind: "method",
      visibility: "public",
      startLine: 10,
      endLine: 13,
      cyclomaticComplexity: 1,
    });

    // PricingEngine.cs (contains LineItem record + PricingEngine class -> NOT a DTO file)
    const pricing = byName("PricingEngine.cs");
    expect(pricing?.isAutoPropertyDto).toBe(false);
    const compute = pricing?.symbols.find((s) => s.name === "ComputeOrderTotal");
    expect(compute?.cyclomaticComplexity).toBeGreaterThanOrEqual(8);

    // Models/OrderDto.cs
    const dto = byName("Models/OrderDto.cs");
    expect(dto?.isAutoPropertyDto).toBe(true);
  });

  it("extracts Minimal API MapGet/MapPost endpoints and records missing-file errors cleanly", async () => {
    const dir = createTempDir("ata-roslyn-minimal-");
    const minimalPath = join(dir, "Endpoints.cs");
    writeFileSync(
      minimalPath,
      `var app = WebApplication.Create();
app.MapGet("/health", () => Results.Ok("ok"));
app.MapPost("/orders", (string id) => string.IsNullOrWhiteSpace(id) ? Results.BadRequest() : Results.Ok(id));
`,
      "utf8",
    );

    const response = await analyzeCSharpFiles([minimalPath, join(dir, "DoesNotExist.cs")]);
    expect(response.files).toHaveLength(1);
    expect(response.errors).toHaveLength(1);
    expect(response.errors[0]?.file).toContain("DoesNotExist.cs");

    const endpoints = response.files[0]?.symbols.filter((s) => s.kind === "endpoint") ?? [];
    expect(endpoints.map((e) => e.route)).toEqual(["GET /health", "POST /orders"]);
    expect(endpoints.every((e) => e.visibility === "public" && e.isEndpoint)).toBe(true);
  });

  it("supports injectable runners and graceful unavailability handling", async () => {
    const mocked = await analyzeCSharpFiles(["/fake/Foo.cs"], {
      runner: async (req) => ({
        version: "1",
        elapsedMs: 1.5,
        files: req.files.map((file) => ({
          file,
          isAutoPropertyDto: false,
          symbols: [],
          errorPaths: [],
          branches: [],
        })),
        errors: [],
      }),
    });
    expect(mocked.files).toHaveLength(1);

    const prevEnv = process.env.ATA_DOTNET_AST_ANALYZER_DLL;
    process.env.ATA_DOTNET_AST_ANALYZER_DLL = "/nonexistent/DotNetAstAnalyzer.dll";
    try {
      const graceful = await tryAnalyzeCSharpFiles(["/fake/Foo.cs"], {
        analyzerDllPath: "/nonexistent/DotNetAstAnalyzer.dll",
        dotnetCommand: "dotnet-does-not-exist-xyz",
      });
      expect(graceful.available).toBe(false);
      expect(graceful.response.files).toEqual([]);
    } finally {
      if (prevEnv === undefined) {
        delete process.env.ATA_DOTNET_AST_ANALYZER_DLL;
      } else {
        process.env.ATA_DOTNET_AST_ANALYZER_DLL = prevEnv;
      }
    }
  });

  it("batch-parses 500 synthetic C# files in under 1000 ms (excluding cold dotnet launch)", async () => {
    const dir = createTempDir("ata-roslyn-bench-");
    const files: string[] = [];

    for (let i = 0; i < 500; i++) {
      const filePath = join(dir, `Service${i}.cs`);
      writeFileSync(
        filePath,
        `namespace Bench;
public sealed class Service${i}
{
    public int Compute(int x, string? label)
    {
        if (x < 0) return 0;
        var text = label ?? "default";
        try
        {
            return text.Length > 0 ? x * 2 : x;
        }
        catch (System.Exception)
        {
            return -1;
        }
    }
}
`,
        "utf8",
      );
      files.push(filePath);
    }

    const response = await analyzeCSharpFiles(files);
    expect(response.errors).toEqual([]);
    expect(response.files).toHaveLength(500);
    expect(response.elapsedMs).toBeLessThan(1000);
  }, 15_000);
});
