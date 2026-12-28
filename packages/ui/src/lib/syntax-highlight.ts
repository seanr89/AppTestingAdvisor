import type { SourceLanguage } from "@ata/shared";

export type TokenKind =
  | "keyword"
  | "type"
  | "string"
  | "number"
  | "comment"
  | "function"
  | "operator"
  | "attribute"
  | "property"
  | "plain";

export interface SyntaxToken {
  kind: TokenKind;
  text: string;
  offset?: number;
}

const TS_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "get",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "override",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "satisfies",
  "set",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const TS_TYPES = new Set([
  "Array",
  "Boolean",
  "Date",
  "Error",
  "Map",
  "Number",
  "Object",
  "Promise",
  "Record",
  "RegExp",
  "Set",
  "String",
  "Symbol",
  "any",
  "bigint",
  "boolean",
  "never",
  "number",
  "object",
  "string",
  "symbol",
  "unknown",
]);

const CS_KEYWORDS = new Set([
  "abstract",
  "as",
  "async",
  "await",
  "base",
  "break",
  "case",
  "catch",
  "checked",
  "class",
  "const",
  "continue",
  "default",
  "delegate",
  "do",
  "else",
  "enum",
  "event",
  "explicit",
  "extern",
  "false",
  "finally",
  "fixed",
  "for",
  "foreach",
  "get",
  "goto",
  "if",
  "implicit",
  "in",
  "init",
  "interface",
  "internal",
  "is",
  "lock",
  "namespace",
  "new",
  "not",
  "null",
  "operator",
  "or",
  "and",
  "out",
  "override",
  "params",
  "private",
  "protected",
  "public",
  "readonly",
  "record",
  "ref",
  "required",
  "return",
  "sealed",
  "set",
  "sizeof",
  "stackalloc",
  "static",
  "struct",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "unchecked",
  "unsafe",
  "using",
  "var",
  "virtual",
  "void",
  "volatile",
  "when",
  "where",
  "while",
  "yield",
]);

const CS_TYPES = new Set([
  "Action",
  "CancellationToken",
  "DateTime",
  "DateTimeOffset",
  "Dictionary",
  "Exception",
  "Func",
  "Guid",
  "IEnumerable",
  "IReadOnlyList",
  "List",
  "Task",
  "ValueTask",
  "bool",
  "byte",
  "char",
  "decimal",
  "double",
  "float",
  "int",
  "long",
  "object",
  "sbyte",
  "short",
  "string",
  "uint",
  "ulong",
  "ushort",
]);

const DART_KEYWORDS = new Set([
  "abstract",
  "as",
  "assert",
  "async",
  "await",
  "base",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "covariant",
  "default",
  "deferred",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "extension",
  "external",
  "factory",
  "false",
  "final",
  "finally",
  "for",
  "get",
  "hide",
  "if",
  "implements",
  "import",
  "in",
  "interface",
  "is",
  "late",
  "library",
  "mixin",
  "new",
  "null",
  "on",
  "operator",
  "part",
  "required",
  "rethrow",
  "return",
  "sealed",
  "set",
  "show",
  "static",
  "super",
  "switch",
  "sync",
  "this",
  "throw",
  "true",
  "try",
  "typedef",
  "var",
  "void",
  "when",
  "while",
  "with",
  "yield",
]);

const DART_TYPES = new Set([
  "bool",
  "double",
  "dynamic",
  "int",
  "num",
  "Duration",
  "Exception",
  "Error",
  "Future",
  "Iterable",
  "List",
  "Map",
  "Never",
  "Object",
  "RegExp",
  "Set",
  "State",
  "StatelessWidget",
  "StatefulWidget",
  "Stream",
  "String",
  "Symbol",
  "Type",
  "Uri",
  "Widget",
]);

function pushToken(tokens: SyntaxToken[], kind: TokenKind, text: string): void {
  if (text.length === 0) {
    return;
  }
  const prev = tokens[tokens.length - 1];
  if (prev && prev.kind === kind) {
    prev.text += text;
  } else {
    tokens.push({ kind, text });
  }
}

function tokenizeCodeLine(
  line: string,
  keywords: ReadonlySet<string>,
  builtinTypes: ReadonlySet<string>,
  isCSharp: boolean,
  inBlockComment: boolean,
): { tokens: SyntaxToken[]; inBlockComment: boolean } {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  let blockComment = inBlockComment;
  const len = line.length;

  while (i < len) {
    if (blockComment) {
      const endIdx = line.indexOf("*/", i);
      if (endIdx === -1) {
        pushToken(tokens, "comment", line.slice(i));
        return { tokens, inBlockComment: true };
      }
      pushToken(tokens, "comment", line.slice(i, endIdx + 2));
      i = endIdx + 2;
      blockComment = false;
      continue;
    }

    const ch = line[i] ?? "";
    const next = line[i + 1] ?? "";

    // Line comments
    if (ch === "/" && next === "/") {
      pushToken(tokens, "comment", line.slice(i));
      break;
    }

    // Block comments
    if (ch === "/" && next === "*") {
      const endIdx = line.indexOf("*/", i + 2);
      if (endIdx === -1) {
        pushToken(tokens, "comment", line.slice(i));
        return { tokens, inBlockComment: true };
      }
      pushToken(tokens, "comment", line.slice(i, endIdx + 2));
      i = endIdx + 2;
      continue;
    }

    // Decorators / attributes
    if (!isCSharp && ch === "@" && /[A-Za-z_]/.test(next)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_.]/.test(line[j] ?? "")) {
        j += 1;
      }
      pushToken(tokens, "attribute", line.slice(i, j));
      i = j;
      continue;
    }

    if (isCSharp && ch === "[" && tokens.every((t) => t.kind === "plain" && t.text.trim() === "")) {
      const closeIdx = line.indexOf("]", i + 1);
      if (closeIdx > i + 1 && /^[A-Za-z]/.test(next)) {
        pushToken(tokens, "attribute", line.slice(i, closeIdx + 1));
        i = closeIdx + 1;
        continue;
      }
    }

    // Strings (single, double, template literal)
    if (ch === '"' || ch === "'" || (!isCSharp && ch === "`")) {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        const curr = line[j];
        if (curr === "\\") {
          j += 2;
          continue;
        }
        if (curr === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      pushToken(tokens, "string", line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[0-9a-fA-FxXoObB._mMdDfFlL]/.test(line[j] ?? "")) {
        j += 1;
      }
      pushToken(tokens, "number", line.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(line[j] ?? "")) {
        j += 1;
      }
      const word = line.slice(i, j);
      let lookahead = j;
      while (lookahead < len && line[lookahead] === " ") {
        lookahead += 1;
      }
      const nextChar = line[lookahead] ?? "";

      if (keywords.has(word)) {
        pushToken(tokens, "keyword", word);
      } else if (builtinTypes.has(word)) {
        pushToken(tokens, "type", word);
      } else if (nextChar === "(") {
        pushToken(tokens, "function", word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
        pushToken(tokens, "type", word);
      } else {
        pushToken(tokens, "plain", word);
      }
      i = j;
      continue;
    }

    // Operators / punctuation
    if (/[+\-*/%=&|!<>?:^~]/.test(ch)) {
      pushToken(tokens, "operator", ch);
      i += 1;
      continue;
    }

    pushToken(tokens, "plain", ch);
    i += 1;
  }

  return { tokens, inBlockComment: blockComment };
}

function tokenizeJsonLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i] ?? "";
    if (ch === '"') {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === '"') {
          j += 1;
          break;
        }
        j += 1;
      }
      const text = line.slice(i, j);
      let look = j;
      while (look < line.length && line[look] === " ") {
        look += 1;
      }
      pushToken(tokens, line[look] === ":" ? "property" : "string", text);
      i = j;
      continue;
    }
    if (/[0-9-]/.test(ch) && /[0-9]/.test(ch === "-" ? (line[i + 1] ?? "") : ch)) {
      let j = i + 1;
      while (j < line.length && /[0-9.eE+-]/.test(line[j] ?? "")) {
        j += 1;
      }
      pushToken(tokens, "number", line.slice(i, j));
      i = j;
      continue;
    }
    const rest = line.slice(i);
    const literalMatch = /^(?:true|false|null)\b/.exec(rest);
    if (literalMatch) {
      pushToken(tokens, "keyword", literalMatch[0]);
      i += literalMatch[0].length;
      continue;
    }
    pushToken(tokens, "plain", ch);
    i += 1;
  }
  return tokens;
}

function finalizeOffsets(lines: SyntaxToken[][]): SyntaxToken[][] {
  for (const line of lines) {
    let offset = 0;
    for (const token of line) {
      token.offset = offset;
      offset += token.text.length;
    }
  }
  return lines;
}

/**
 * Deterministic, zero-dependency syntax tokenizer for read-only source inspection.
 * Guarantees instantaneous Vite builds and offline rendering for TS/JS/C#/JSON/XML.
 */
export function tokenizeSource(source: string, language: SourceLanguage): SyntaxToken[][] {
  const normalized = source.replace(/\r\n/g, "\n");
  const lines = normalized.length === 0 ? [""] : normalized.split("\n");

  if (language === "typescript" || language === "javascript") {
    let inBlockComment = false;
    return finalizeOffsets(
      lines.map((line) => {
        const res = tokenizeCodeLine(line, TS_KEYWORDS, TS_TYPES, false, inBlockComment);
        inBlockComment = res.inBlockComment;
        return res.tokens;
      }),
    );
  }

  if (language === "csharp") {
    let inBlockComment = false;
    return finalizeOffsets(
      lines.map((line) => {
        const res = tokenizeCodeLine(line, CS_KEYWORDS, CS_TYPES, true, inBlockComment);
        inBlockComment = res.inBlockComment;
        return res.tokens;
      }),
    );
  }

  if (language === "dart") {
    let inBlockComment = false;
    return finalizeOffsets(
      lines.map((line) => {
        const res = tokenizeCodeLine(line, DART_KEYWORDS, DART_TYPES, false, inBlockComment);
        inBlockComment = res.inBlockComment;
        return res.tokens;
      }),
    );
  }

  if (language === "json") {
    return finalizeOffsets(lines.map((line) => tokenizeJsonLine(line)));
  }

  return finalizeOffsets(
    lines.map((line) => (line.length === 0 ? [] : [{ kind: "plain", text: line }])),
  );
}
