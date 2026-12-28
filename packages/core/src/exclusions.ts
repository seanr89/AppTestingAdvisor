import type { Ecosystem } from "@ata/shared";

/**
 * Default noise-exclusion globs per ecosystem, matching Section 4 of the design document.
 */
export const DEFAULT_EXCLUSION_PATTERNS: Record<Ecosystem, readonly string[]> = {
  "node-ts": [
    "**/*.d.ts",
    "**/dist/**",
    "**/build/**",
    "**/node_modules/**",
    "**/*.generated.*",
    "**/__generated__/**",
  ],
  dotnet: [
    "**/Migrations/**",
    "**/*.Designer.cs",
    "**/*.g.cs",
    "**/*.g.i.cs",
    "**/obj/**",
    "**/bin/**",
  ],
  "flutter-dart": [
    "**/*.g.dart",
    "**/*.freezed.dart",
    "**/*.mocks.dart",
    "**/*.gr.dart",
    "**/*.config.dart",
    "**/*.pb.dart",
    "**/*.pbenum.dart",
    "**/*.pbjson.dart",
    "**/*.pbserver.dart",
    "**/.dart_tool/**",
    "**/build/**",
    "**/.fvm/**",
    "**/ephemeral/**",
  ],
};

export interface ExclusionOptions {
  /** Optional file contents used for barrel re-export and auto-property DTO heuristics. */
  content?: string;
  /** Additional user-configured POSIX glob patterns to exclude. */
  extraExcludePatterns?: readonly string[];
  /** Override whether to run the barrel re-export heuristic for `index.{ts,tsx,js,jsx,mts,cts}` (default: true). */
  checkBarrelFiles?: boolean;
  /** Override whether to run the auto-property DTO/record heuristic for `.cs` files (default: true). */
  checkAutoPropertyDtos?: boolean;
}

export interface ExclusionResult {
  excluded: boolean;
  reason?: string;
  matchedPattern?: string;
}

/**
 * Converts a path to POSIX forward slashes, collapsing duplicate slashes (while keeping
 * a leading `//` for UNC paths untouched) and stripping leading `./` segments.
 */
export function toPosixPath(filePath: string): string {
  const replaced = filePath.replace(/\\/g, "/");
  const isUnc = replaced.startsWith("//");
  const collapsed = isUnc
    ? `//${replaced.slice(2).replace(/\/+/g, "/")}`
    : replaced.replace(/\/+/g, "/");
  return collapsed.replace(/^(?:\.\/)+/, "");
}

function escapeRegexChar(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compiles a POSIX glob pattern supporting globstar (`**`), `*`, and `?` into a RegExp.
 */
export function compileGlob(pattern: string): RegExp {
  const normalized = toPosixPath(pattern);
  let regex = "^";
  let i = 0;

  while (i < normalized.length) {
    const char = normalized[i];
    if (char === undefined) {
      break;
    }

    if (char === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          // `**/` matches zero or more directory segments.
          regex += "(?:.*/)?";
          i += 3;
          continue;
        }
        // Trailing or standalone `**` matches everything including `/`.
        regex += ".*";
        i += 2;
        continue;
      }
      // Single `*` matches anything except `/`.
      regex += "[^/]*";
      i += 1;
      continue;
    }

    if (char === "?") {
      regex += "[^/]";
      i += 1;
      continue;
    }

    regex += escapeRegexChar(char);
    i += 1;
  }

  regex += "$";
  return new RegExp(regex);
}

/**
 * Matches a POSIX glob pattern against a file path (normalized to POSIX forward slashes).
 */
export function matchGlob(pattern: string, filePath: string): boolean {
  const posixPath = toPosixPath(filePath);
  return compileGlob(pattern).test(posixPath);
}

/**
 * Strips JavaScript/TypeScript single-line (`//`) and block (`/* ... *\/`) comments while
 * preserving string literals so URLs or globs inside quotes are not corrupted.
 */
function stripJsComments(content: string): string {
  let result = "";
  let i = 0;

  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < content.length && content[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      result += " ";
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      result += ch;
      i += 1;
      while (i < content.length) {
        const inner = content[i];
        result += inner;
        if (inner === "\\" && i + 1 < content.length) {
          result += content[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (inner === quote) {
          break;
        }
      }
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

const REEXPORT_STATEMENT_PATTERN =
  /^export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s+from\s+(?:"[^"]*"|'[^']*')$/;

const BARREL_FILENAME_PATTERN = /(?:^|\/)index\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

/**
 * Returns true if the given TypeScript/JavaScript source contains exclusively re-export
 * statements (`export ... from "..."` or `export type ... from "..."`) after ignoring
 * comments and blank lines.
 *
 * Returns false for empty/comment-only files or files with any runtime declarations,
 * imports, or default expressions.
 */
export function isBarrelReexportFile(content: string): boolean {
  const withoutComments = stripJsComments(content).trim();
  if (withoutComments.length === 0) {
    return false;
  }

  const statements: string[] = [];
  let current = "";
  let quote: string | null = null;
  let braceDepth = 0;

  for (let i = 0; i < withoutComments.length; i += 1) {
    const ch = withoutComments[i];
    if (ch === undefined) {
      break;
    }

    if (quote !== null) {
      current += ch;
      if (ch === "\\" && i + 1 < withoutComments.length) {
        current += withoutComments[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }

    if (ch === "{") {
      braceDepth += 1;
      current += ch;
      continue;
    }

    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      current += ch;
      continue;
    }

    if (ch === ";" && braceDepth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = "";
      continue;
    }

    if (ch === "\n" && braceDepth === 0) {
      const trimmed = current.trim();
      // Handle semicolon-less single-line `export ... from '...'` statements.
      if (trimmed.length > 0 && REEXPORT_STATEMENT_PATTERN.test(trimmed.replace(/\s+/g, " "))) {
        statements.push(trimmed);
        current = "";
        continue;
      }
    }

    current += ch;
  }

  const trailing = current.trim();
  if (trailing.length > 0) {
    statements.push(trailing);
  }

  if (statements.length === 0) {
    return false;
  }

  return statements.every((stmt) => REEXPORT_STATEMENT_PATTERN.test(stmt.replace(/\s+/g, " ")));
}

/**
 * Strips C# comments, preprocessor directives, and string/char literals for lightweight
 * heuristic inspection without a Roslyn dependency.
 */
function stripCSharpCommentsAndStrings(content: string): string {
  let result = "";
  let i = 0;

  while (i < content.length) {
    const ch = content[i];
    const next = content[i + 1];

    // Preprocessor directive at start of line.
    if (ch === "#" && (i === 0 || content[i - 1] === "\n")) {
      while (i < content.length && content[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Single-line comment (`//` or `///`).
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < content.length && content[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Block comment.
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < content.length && !(content[i] === "*" && content[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      result += " ";
      continue;
    }

    // Raw string literal (`"""..."""`).
    if (ch === '"' && next === '"' && content[i + 2] === '"') {
      let quoteCount = 0;
      while (i < content.length && content[i] === '"') {
        quoteCount += 1;
        i += 1;
      }
      const terminator = '"'.repeat(quoteCount);
      const endIdx = content.indexOf(terminator, i);
      i = endIdx === -1 ? content.length : endIdx + quoteCount;
      result += '""';
      continue;
    }

    // Verbatim string literal (`@"..."` or `$@"..."`).
    if (
      (ch === "@" && next === '"') ||
      (ch === "$" && next === "@" && content[i + 2] === '"') ||
      (ch === "@" && next === "$" && content[i + 2] === '"')
    ) {
      const startOffset = ch === "@" && next === '"' ? 2 : 3;
      i += startOffset;
      while (i < content.length) {
        if (content[i] === '"') {
          if (content[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      result += '""';
      continue;
    }

    // Regular or interpolated string literal.
    if (ch === '"' || (ch === "$" && next === '"')) {
      i += ch === "$" ? 2 : 1;
      while (i < content.length) {
        if (content[i] === "\\" && i + 1 < content.length) {
          i += 2;
          continue;
        }
        if (content[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      result += '""';
      continue;
    }

    // Char literal.
    if (ch === "'") {
      i += 1;
      while (i < content.length) {
        if (content[i] === "\\" && i + 1 < content.length) {
          i += 2;
          continue;
        }
        if (content[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      result += "''";
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

/**
 * Strips leading `[...]` C# attribute blocks (including nested parentheses) from text.
 */
function stripLeadingAttributes(input: string): string {
  let text = input.trimStart();
  while (text.startsWith("[")) {
    let depth = 0;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "[") {
        depth += 1;
      } else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          text = text.slice(i + 1).trimStart();
          break;
        }
      }
      i += 1;
    }
    if (depth !== 0) {
      break;
    }
  }
  return text;
}

function findMatchingBrace(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findMatchingParen(text: string, openIndex: number): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

const AUTO_PROPERTY_ACCESSORS_PATTERN =
  /^(?:(?:public|internal|private|protected)\s+)?(?:get|set|init)\s*;\s*(?:(?:(?:public|internal|private|protected)\s+)?(?:get|set|init)\s*;\s*)?$/;

/**
 * Validates that every member inside a C# DTO type body is strictly an auto-property
 * (e.g., `public string Name { get; set; }`, `{ get; init; }`, `{ get; }`).
 */
function hasOnlyAutoProperties(body: string): boolean {
  let rest = body.trim();

  while (rest.length > 0) {
    rest = stripLeadingAttributes(rest);
    if (rest.length === 0) {
      return true;
    }

    const braceOpen = rest.indexOf("{");
    if (braceOpen === -1) {
      // Any leftover non-property declaration (field, expression-bodied member, etc.) disqualifies.
      return false;
    }

    const header = rest.slice(0, braceOpen).trim();
    // Reject methods, constructors, indexers with logic, or nested type declarations.
    if (
      header.length === 0 ||
      header.includes("=>") ||
      header.includes("(") ||
      header.includes(")") ||
      header.includes(";") ||
      /\b(?:class|struct|record|interface|enum|event|delegate|operator)\b/.test(header)
    ) {
      return false;
    }

    const braceClose = findMatchingBrace(rest, braceOpen);
    if (braceClose === -1) {
      return false;
    }

    const accessors = rest.slice(braceOpen + 1, braceClose).trim();
    if (!AUTO_PROPERTY_ACCESSORS_PATTERN.test(accessors)) {
      return false;
    }

    // Consume optional default property initializer (`= ...;`).
    let after = rest.slice(braceClose + 1).trimStart();
    if (after.startsWith("=")) {
      const semi = after.indexOf(";");
      if (semi === -1) {
        return false;
      }
      const initializer = after.slice(1, semi);
      if (initializer.includes("{") || initializer.includes("=>")) {
        return false;
      }
      after = after.slice(semi + 1);
    }

    rest = after.trimStart();
  }

  return true;
}

const CSHARP_TYPE_DECL_PATTERN =
  /^(?:(?:public|internal|private|protected|sealed|abstract|partial|readonly|static|file|new)\s+)*(?:record(?:\s+(?:class|struct))?|class|struct)\s+[A-Za-z_]\w*(?:\s*<[^>{;]+>)?/;

function validateCSharpDeclarations(source: string): number {
  let rest = source.trim();
  let dtoCount = 0;

  while (rest.length > 0) {
    rest = stripLeadingAttributes(rest);
    if (rest.length === 0) {
      break;
    }

    // Ignore `using ...;` and file-scoped `namespace ...;` directives.
    if (rest.startsWith("using ") || rest.startsWith("global using ")) {
      const semi = rest.indexOf(";");
      if (semi === -1) {
        return -1;
      }
      rest = rest.slice(semi + 1).trimStart();
      continue;
    }

    if (rest.startsWith("namespace ")) {
      const semi = rest.indexOf(";");
      const braceOpen = rest.indexOf("{");
      if (semi !== -1 && (braceOpen === -1 || semi < braceOpen)) {
        rest = rest.slice(semi + 1).trimStart();
        continue;
      }
      if (braceOpen !== -1) {
        const braceClose = findMatchingBrace(rest, braceOpen);
        if (braceClose === -1) {
          return -1;
        }
        const innerCount = validateCSharpDeclarations(rest.slice(braceOpen + 1, braceClose));
        if (innerCount < 0) {
          return -1;
        }
        dtoCount += innerCount;
        rest = rest.slice(braceClose + 1).trimStart();
        continue;
      }
      return -1;
    }

    const typeMatch = CSHARP_TYPE_DECL_PATTERN.exec(rest);
    if (!typeMatch) {
      return -1;
    }

    const isRecord = /\brecord\b/.test(typeMatch[0]);
    let afterHeader = rest.slice(typeMatch[0].length).trimStart();

    // Optional primary constructor parameter list (`(...)`).
    if (afterHeader.startsWith("(")) {
      if (!isRecord) {
        // Non-record classes with primary constructors may carry service dependencies/logic.
        return -1;
      }
      const parenClose = findMatchingParen(afterHeader, 0);
      if (parenClose === -1) {
        return -1;
      }
      afterHeader = afterHeader.slice(parenClose + 1).trimStart();
    }

    // Optional base type / interface list (`: Base, IFoo`) and generic constraints (`where T : ...`).
    if (afterHeader.startsWith(":")) {
      let idx = 1;
      while (idx < afterHeader.length) {
        const ch = afterHeader[idx];
        if (ch === ";" || ch === "{") {
          break;
        }
        idx += 1;
      }
      afterHeader = afterHeader.slice(idx).trimStart();
    }

    if (afterHeader.startsWith(";")) {
      if (!isRecord) {
        return -1;
      }
      dtoCount += 1;
      rest = afterHeader.slice(1).trimStart();
      continue;
    }

    if (afterHeader.startsWith("{")) {
      const braceClose = findMatchingBrace(afterHeader, 0);
      if (braceClose === -1) {
        return -1;
      }
      const body = afterHeader.slice(1, braceClose).trim();
      if (body.length === 0) {
        if (!isRecord) {
          return -1;
        }
      } else if (!hasOnlyAutoProperties(body)) {
        return -1;
      }
      dtoCount += 1;
      rest = afterHeader.slice(braceClose + 1).trimStart();
      continue;
    }

    return -1;
  }

  return dtoCount;
}

/**
 * Lightweight heuristic that returns true when a C# file contains exclusively simple
 * positional `record` declarations or `record`/`class`/`struct` DTOs with auto-properties
 * and no method logic, computed getters, or control flow.
 */
export function isAutoPropertyDto(content: string): boolean {
  const cleaned = stripCSharpCommentsAndStrings(content);
  const dtoCount = validateCSharpDeclarations(cleaned);
  return dtoCount > 0;
}

const DART_BARREL_STATEMENT_PATTERN =
  /^(?:library(?:\s+[A-Za-z_][\w.]*)?|export\s+(?:"[^"]*"|'[^']*')(?:\s+(?:show|hide)\s+[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)*)$/;

/**
 * Returns true if the given Dart source contains exclusively `export '...'` directives
 * (and optional `library ...;` header) after stripping comments and blank lines.
 */
export function isDartBarrelExportFile(content: string): boolean {
  const withoutComments = stripJsComments(content).trim();
  if (withoutComments.length === 0) {
    return false;
  }
  const statements = withoutComments
    .split(";")
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part.length > 0);
  if (statements.length === 0) {
    return false;
  }
  const hasExport = statements.some((stmt) => stmt.startsWith("export "));
  if (!hasExport) {
    return false;
  }
  return statements.every((stmt) => DART_BARREL_STATEMENT_PATTERN.test(stmt));
}

/**
 * Evaluates whether a file path (and optional content) should be excluded as noise.
 */
export function evaluateExclusion(
  filePath: string,
  ecosystem: Ecosystem,
  options: ExclusionOptions = {},
): ExclusionResult {
  const posixPath = toPosixPath(filePath);
  const defaultPatterns = DEFAULT_EXCLUSION_PATTERNS[ecosystem];
  const extraPatterns = options.extraExcludePatterns ?? [];

  for (const pattern of defaultPatterns) {
    if (matchGlob(pattern, posixPath)) {
      return {
        excluded: true,
        reason: `Excluded by default ${ecosystem} pattern (${pattern})`,
        matchedPattern: pattern,
      };
    }
  }

  for (const pattern of extraPatterns) {
    if (matchGlob(pattern, posixPath)) {
      return {
        excluded: true,
        reason: `Excluded by configured pattern (${pattern})`,
        matchedPattern: pattern,
      };
    }
  }

  const checkBarrel = options.checkBarrelFiles ?? true;
  if (
    checkBarrel &&
    ecosystem === "node-ts" &&
    options.content !== undefined &&
    BARREL_FILENAME_PATTERN.test(posixPath) &&
    isBarrelReexportFile(options.content)
  ) {
    return {
      excluded: true,
      reason: "Barrel re-export file (index.ts)",
    };
  }

  if (
    checkBarrel &&
    ecosystem === "flutter-dart" &&
    options.content !== undefined &&
    posixPath.endsWith(".dart") &&
    isDartBarrelExportFile(options.content)
  ) {
    return {
      excluded: true,
      reason: "Barrel export-only Dart file",
    };
  }

  const checkDto = options.checkAutoPropertyDtos ?? true;
  if (
    checkDto &&
    ecosystem === "dotnet" &&
    options.content !== undefined &&
    posixPath.endsWith(".cs") &&
    isAutoPropertyDto(options.content)
  ) {
    return {
      excluded: true,
      reason: "Auto-property DTO/record with no method logic",
    };
  }

  return { excluded: false };
}

/**
 * Convenience boolean wrapper around {@link evaluateExclusion}.
 */
export function shouldExcludeFile(
  filePath: string,
  ecosystem: Ecosystem,
  options: ExclusionOptions = {},
): boolean {
  return evaluateExclusion(filePath, ecosystem, options).excluded;
}
