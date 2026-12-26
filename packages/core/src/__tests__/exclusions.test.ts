import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXCLUSION_PATTERNS,
  evaluateExclusion,
  isAutoPropertyDto,
  isBarrelReexportFile,
  matchGlob,
  shouldExcludeFile,
  toPosixPath,
} from "../exclusions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.resolve(__dirname, "../../../../fixtures/polyglot-sample");
const EXPECTED_GAPS = JSON.parse(
  readFileSync(path.join(FIXTURE_DIR, "EXPECTED_GAPS.json"), "utf8"),
) as {
  gaps: Array<{ file: string; ecosystem: "node-ts" | "dotnet" }>;
  fullyCoveredControls: Array<{ file: string; ecosystem: "node-ts" | "dotnet" }>;
  excludedNoiseFiles: Array<{ file: string; ecosystem: "node-ts" | "dotnet"; reason: string }>;
};

describe("toPosixPath & matchGlob", () => {
  it("normalizes Windows backslashes and leading ./", () => {
    expect(toPosixPath(".\\src\\api\\handler.ts")).toBe("src/api/handler.ts");
    expect(toPosixPath("C:\\repo\\Api\\OrderService.cs")).toBe("C:/repo/Api/OrderService.cs");
    expect(toPosixPath("a//b///c.ts")).toBe("a/b/c.ts");
  });

  it("matches default ecosystem globs at both root and nested depths", () => {
    expect(matchGlob("**/*.d.ts", "types.d.ts")).toBe(true);
    expect(matchGlob("**/*.d.ts", "ts-app/src/types.d.ts")).toBe(true);
    expect(matchGlob("**/dist/**", "dist/index.js")).toBe(true);
    expect(matchGlob("**/dist/**", "packages/app/dist/sub/file.js")).toBe(true);
    expect(matchGlob("**/build/**", "build/out.js")).toBe(true);
    expect(matchGlob("**/node_modules/**", "node_modules/pkg/index.js")).toBe(true);
    expect(matchGlob("**/*.generated.*", "src/schema.generated.ts")).toBe(true);
    expect(matchGlob("**/__generated__/**", "src/__generated__/types.ts")).toBe(true);

    expect(matchGlob("**/Migrations/**", "Migrations/Init.cs")).toBe(true);
    expect(matchGlob("**/Migrations/**", "dotnet-api/src/DotNetApi/Migrations/Init.cs")).toBe(true);
    expect(matchGlob("**/*.Designer.cs", "Sample.Designer.cs")).toBe(true);
    expect(matchGlob("**/*.g.cs", "obj/App.g.cs")).toBe(true);
    expect(matchGlob("**/*.g.i.cs", "Views/Main.g.i.cs")).toBe(true);
    expect(matchGlob("**/obj/**", "obj/Debug/net9.0/App.cs")).toBe(true);
    expect(matchGlob("**/bin/**", "src/bin/Release/net9.0/App.cs")).toBe(true);

    expect(DEFAULT_EXCLUSION_PATTERNS["node-ts"].length).toBeGreaterThanOrEqual(6);
    expect(DEFAULT_EXCLUSION_PATTERNS.dotnet.length).toBeGreaterThanOrEqual(6);
  });
});

describe("exclusions against fixtures/polyglot-sample", () => {
  it("excludes all 5 seeded noise files from EXPECTED_GAPS.json", () => {
    expect(EXPECTED_GAPS.excludedNoiseFiles).toHaveLength(5);

    for (const noise of EXPECTED_GAPS.excludedNoiseFiles) {
      const content = readFileSync(path.join(FIXTURE_DIR, noise.file), "utf8");
      const result = evaluateExclusion(noise.file, noise.ecosystem, { content });
      expect(result.excluded, `Expected ${noise.file} to be excluded`).toBe(true);
      expect(result.reason).toBeTruthy();
    }
  });

  it("does NOT exclude any real source file in EXPECTED_GAPS.json", () => {
    const seen = new Set<string>();
    const allReal = [...EXPECTED_GAPS.gaps, ...EXPECTED_GAPS.fullyCoveredControls];

    for (const item of allReal) {
      if (seen.has(item.file)) {
        continue;
      }
      seen.add(item.file);
      const content = readFileSync(path.join(FIXTURE_DIR, item.file), "utf8");
      const result = evaluateExclusion(item.file, item.ecosystem, { content });
      expect(result.excluded, `Expected ${item.file} NOT to be excluded (${result.reason})`).toBe(
        false,
      );
    }
  });

  it("supports configurable extraExcludePatterns with POSIX normalization", () => {
    expect(
      shouldExcludeFile("src\\legacy\\old-adapter.ts", "node-ts", {
        extraExcludePatterns: ["**/legacy/**"],
      }),
    ).toBe(true);
    expect(
      shouldExcludeFile("src/modern/adapter.ts", "node-ts", {
        extraExcludePatterns: ["**/legacy/**"],
      }),
    ).toBe(false);
  });
});

describe("isBarrelReexportFile", () => {
  it("returns true for pure re-export files", () => {
    expect(
      isBarrelReexportFile(`
        // Barrel exports
        export { foo, bar } from "./foo.js";
        export type { Baz } from './types.js';
        export * from "./utils.js";
        export * as math from "./math.js";
      `),
    ).toBe(true);

    expect(
      isBarrelReexportFile(`
        /* multi-line export */
        export {
          alpha,
          beta,
        } from "./alpha.js"
      `),
    ).toBe(true);

    expect(isBarrelReexportFile(`export { default as Widget } from "./widget.js"`)).toBe(true);
  });

  it("returns false for empty, comment-only, or files with logic/imports", () => {
    expect(isBarrelReexportFile("")).toBe(false);
    expect(isBarrelReexportFile("  // only comment\n/* block */\n")).toBe(false);
    expect(
      isBarrelReexportFile(`
        export { foo } from "./foo.js";
        export const VERSION = "1.0.0";
      `),
    ).toBe(false);
    expect(
      isBarrelReexportFile(`
        import { foo } from "./foo.js";
        export default foo;
      `),
    ).toBe(false);
  });
});

describe("isAutoPropertyDto", () => {
  it("returns true for positional records and auto-property DTO classes", () => {
    expect(
      isAutoPropertyDto(`
        namespace App.Models;
        /// <summary>Simple DTO</summary>
        public sealed record OrderDto(Guid Id, string Name, decimal Total);
      `),
    ).toBe(true);

    expect(
      isAutoPropertyDto(`
        using System.Text.Json.Serialization;

        namespace App.Contracts
        {
            [Serializable]
            public class CreateOrderRequest
            {
                [JsonPropertyName("customer_id")]
                public string CustomerId { get; set; } = string.Empty;
                public decimal Amount { get; init; }
                public string? Notes { get; private set; }
            }
        }
      `),
    ).toBe(true);

    expect(
      isAutoPropertyDto(`
        namespace App.Contracts;
        public readonly record struct Point(int X, int Y);
      `),
    ).toBe(true);
  });

  it("returns false when file contains methods, computed properties, or logic", () => {
    expect(isAutoPropertyDto("")).toBe(false);
    expect(
      isAutoPropertyDto(`
        namespace App.Models;
        public sealed record Money(decimal Amount, string Currency)
        {
            public Money Add(Money other) => new(Amount + other.Amount, Currency);
        }
      `),
    ).toBe(false);
    expect(
      isAutoPropertyDto(`
        namespace App.Models;
        public class PersonDto
        {
            public string First { get; set; } = "";
            public string Last { get; set; } = "";
            public string FullName => First + " " + Last;
        }
      `),
    ).toBe(false);
    expect(
      isAutoPropertyDto(`
        namespace App.Services;
        public sealed class OrderService
        {
            public string Status { get; set; } = "new";
            public bool IsOpen() { return Status == "open"; }
        }
      `),
    ).toBe(false);
  });
});
