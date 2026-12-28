import { describe, expect, it } from "vitest";
import { tokenizeSource } from "./syntax-highlight";

describe("tokenizeSource", () => {
  it("tokenizes TypeScript keywords, types, functions, strings, and multiline comments", () => {
    const src = [
      "/* block comment",
      "   continues here */",
      'export function greet(name: string): string { return "hi"; }',
    ].join("\n");

    const lines = tokenizeSource(src, "typescript");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject([{ kind: "comment", text: "/* block comment" }]);
    expect(lines[1]).toMatchObject([{ kind: "comment", text: "   continues here */" }]);
    expect(lines[2]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "keyword", text: "export" }),
        expect.objectContaining({ kind: "keyword", text: "function" }),
        expect.objectContaining({ kind: "function", text: "greet" }),
        expect.objectContaining({ kind: "type", text: "string" }),
        expect.objectContaining({ kind: "string", text: '"hi"' }),
      ]),
    );
  });

  it("tokenizes C# attributes, keywords, types, and numbers", () => {
    const src = ["[HttpGet]", "public int GetAge() => 42;"].join("\n");

    const lines = tokenizeSource(src, "csharp");
    expect(lines[0]).toMatchObject([{ kind: "attribute", text: "[HttpGet]" }]);
    expect(lines[1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "keyword", text: "public" }),
        expect.objectContaining({ kind: "type", text: "int" }),
        expect.objectContaining({ kind: "function", text: "GetAge" }),
        expect.objectContaining({ kind: "number", text: "42" }),
      ]),
    );
  });

  it("preserves full line text losslessly for JSON", () => {
    const src = '{"ok": true, "count": 3}';
    const [tokens] = tokenizeSource(src, "json");
    expect(tokens?.map((t) => t.text).join("")).toBe(src);
    expect(tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "property", text: '"ok"' }),
        expect.objectContaining({ kind: "keyword", text: "true" }),
        expect.objectContaining({ kind: "number", text: "3" }),
      ]),
    );
  });

  it("tokenizes Dart keywords, built-in types, annotations, strings, and comments", () => {
    const src = [
      "/// Computes total",
      "@override",
      "Future<String> build(int count) async => 'total: $count';",
    ].join("\n");

    const lines = tokenizeSource(src, "dart");
    expect(lines[0]).toMatchObject([{ kind: "comment", text: "/// Computes total" }]);
    expect(lines[1]).toMatchObject([{ kind: "attribute", text: "@override" }]);
    expect(lines[2]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "type", text: "Future" }),
        expect.objectContaining({ kind: "type", text: "String" }),
        expect.objectContaining({ kind: "function", text: "build" }),
        expect.objectContaining({ kind: "type", text: "int" }),
        expect.objectContaining({ kind: "keyword", text: "async" }),
        expect.objectContaining({ kind: "string", text: "'total: $count'" }),
      ]),
    );
  });
});
