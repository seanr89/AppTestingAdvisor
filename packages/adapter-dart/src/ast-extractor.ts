import type { SymbolKind } from "@ata/shared";
import type {
  DartAstFileResult,
  DartAstSymbol,
  DartBranchLocation,
  DartErrorPath,
} from "./types.js";

/**
 * Strips Dart comments (`//`, `///`, `/* ... *\/`) and string literals (single, double,
 * triple-quoted, and raw `r'...'`/`r"..."`) while replacing stripped characters with spaces
 * and preserving exact newline offsets so 1-indexed line numbers remain exact.
 */
function stripDartCommentsAndStrings(source: string): string {
  const out: string[] = [];
  let i = 0;
  const len = source.length;

  while (i < len) {
    const ch = source[i] ?? "";
    const next = source[i + 1] ?? "";

    // Single-line comment (`//` or `///`)
    if (ch === "/" && next === "/") {
      out.push(" ", " ");
      i += 2;
      while (i < len && source[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }

    // Block comment (`/* ... */`)
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < len) {
        if (source[i] === "*" && source[i + 1] === "/") {
          out.push(" ", " ");
          i += 2;
          break;
        }
        out.push(source[i] === "\n" ? "\n" : " ");
        i += 1;
      }
      continue;
    }

    // Raw string (`r'...'`, `r"..."`, `r'''...'''`, `r"""..."""`)
    if (ch === "r" && (next === "'" || next === '"')) {
      const prev = source[i - 1] ?? "";
      if (!/[A-Za-z0-9_$]/.test(prev)) {
        const quote = next;
        const isTriple = source[i + 2] === quote && source[i + 3] === quote;
        const openLen = isTriple ? 4 : 2;
        for (let k = 0; k < openLen; k += 1) {
          out.push(" ");
        }
        i += openLen;
        while (i < len) {
          if (isTriple) {
            if (source[i] === quote && source[i + 1] === quote && source[i + 2] === quote) {
              out.push(" ", " ", " ");
              i += 3;
              break;
            }
          } else if (source[i] === quote) {
            out.push(" ");
            i += 1;
            break;
          }
          out.push(source[i] === "\n" ? "\n" : " ");
          i += 1;
        }
        continue;
      }
    }

    // Regular or triple-quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const isTriple = source[i + 1] === quote && source[i + 2] === quote;
      const openLen = isTriple ? 3 : 1;
      for (let k = 0; k < openLen; k += 1) {
        out.push(" ");
      }
      i += openLen;
      while (i < len) {
        const cur = source[i] ?? "";
        if (!isTriple && cur === "\\" && i + 1 < len) {
          out.push(" ", source[i + 1] === "\n" ? "\n" : " ");
          i += 2;
          continue;
        }
        if (isTriple) {
          if (cur === quote && source[i + 1] === quote && source[i + 2] === quote) {
            out.push(" ", " ", " ");
            i += 3;
            break;
          }
        } else if (cur === quote) {
          out.push(" ");
          i += 1;
          break;
        }
        out.push(cur === "\n" ? "\n" : " ");
        i += 1;
      }
      continue;
    }

    out.push(ch);
    i += 1;
  }

  return out.join("");
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLine(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = lineStarts[mid] ?? 0;
    if (start <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

function findMatchingBrace(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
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

function findMatchingParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i += 1) {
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

function parseParameterNames(rawParams: string): string[] {
  const cleaned = rawParams.replace(/[{}[\]]/g, " ").trim();
  if (cleaned.length === 0) {
    return [];
  }
  const names: string[] = [];
  let depth = 0;
  let current = "";
  const flush = (): void => {
    const part = current.trim();
    current = "";
    if (part.length === 0) {
      return;
    }
    const withoutDefault = (part.split("=")[0] ?? "").trim();
    const match = /([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(withoutDefault);
    if (match?.[1]) {
      names.push(match[1]);
    }
  };
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i] ?? "";
    if (ch === "<" || ch === "(") {
      depth += 1;
      current += ch;
    } else if (ch === ">" || ch === ")") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === "," && depth === 0) {
      flush();
    } else {
      current += ch;
    }
  }
  flush();
  return names;
}

function countCyclomaticComplexity(body: string): number {
  let cc = 1;
  const keywordMatches = body.match(/\b(?:if|for|while|case|catch)\b/g);
  if (keywordMatches) {
    cc += keywordMatches.length;
  }
  const logicalAnd = body.match(/&&/g);
  if (logicalAnd) {
    cc += logicalAnd.length;
  }
  const logicalOr = body.match(/\|\|/g);
  if (logicalOr) {
    cc += logicalOr.length;
  }
  const nullCoalesce = body.match(/\?\?/g);
  if (nullCoalesce) {
    cc += nullCoalesce.length;
  }
  // Count ternary `?` (excluding `?.`, `??`, `?` nullable type markers followed by identifier/comma/>/))
  const ternaryRe = /(?<![?])(\?)(?![.?=:\s,>)\]])/g;
  const ternarySpacedRe = /\s\?\s/g;
  const ternaries = body.match(ternarySpacedRe);
  if (ternaries) {
    cc += ternaries.length;
  } else {
    const compactTernaries = body.match(ternaryRe);
    if (compactTernaries) {
      cc += compactTernaries.length;
    }
  }
  return cc;
}

const DART_CONTROL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "try",
  "else",
  "do",
  "return",
  "throw",
  "rethrow",
  "class",
  "mixin",
  "enum",
  "extension",
  "typedef",
  "import",
  "export",
  "part",
  "assert",
  "new",
  "await",
  "yield",
]);

function extractBodyRange(
  cleaned: string,
  afterParamsIdx: number,
): { bodyStart: number; bodyEnd: number; endOffset: number } | null {
  let idx = afterParamsIdx;
  const len = cleaned.length;

  // Skip whitespace and modifiers (`async`, `async*`, `sync*`, `: super(...)` initializer lists).
  while (idx < len) {
    const ch = cleaned[idx] ?? "";
    if (/\s/.test(ch)) {
      idx += 1;
      continue;
    }
    if (cleaned.startsWith("async*", idx) || cleaned.startsWith("sync*", idx)) {
      idx += 6;
      continue;
    }
    if (cleaned.startsWith("async", idx) && !/[A-Za-z0-9_$]/.test(cleaned[idx + 5] ?? "")) {
      idx += 5;
      continue;
    }
    if (ch === ":") {
      // Constructor initializer list ends at `{` or `;`.
      let initIdx = idx + 1;
      let parenDepth = 0;
      while (initIdx < len) {
        const ic = cleaned[initIdx] ?? "";
        if (ic === "(") parenDepth += 1;
        else if (ic === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (parenDepth === 0 && (ic === "{" || ic === ";")) break;
        initIdx += 1;
      }
      idx = initIdx;
      continue;
    }
    if (ch === "{") {
      const close = findMatchingBrace(cleaned, idx);
      if (close === -1) {
        return null;
      }
      return { bodyStart: idx, bodyEnd: close, endOffset: close };
    }
    if (cleaned.startsWith("=>", idx)) {
      let exprIdx = idx + 2;
      let parenDepth = 0;
      let braceDepth = 0;
      while (exprIdx < len) {
        const ec = cleaned[exprIdx] ?? "";
        if (ec === "(") parenDepth += 1;
        else if (ec === ")") parenDepth = Math.max(0, parenDepth - 1);
        else if (ec === "{") braceDepth += 1;
        else if (ec === "}") braceDepth = Math.max(0, braceDepth - 1);
        else if (ec === ";" && parenDepth === 0 && braceDepth === 0) {
          return { bodyStart: idx + 2, bodyEnd: exprIdx, endOffset: exprIdx };
        }
        exprIdx += 1;
      }
      return null;
    }
    break;
  }

  return null;
}

function findEnclosingCallable(
  symbols: readonly DartAstSymbol[],
  line: number,
): DartAstSymbol | undefined {
  let best: DartAstSymbol | undefined;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const sym of symbols) {
    if (sym.kind === "class") {
      continue;
    }
    if (line >= sym.startLine && line <= sym.endLine) {
      const span = sym.endLine - sym.startLine;
      if (span < bestSpan) {
        best = sym;
        bestSpan = span;
      }
    }
  }
  return best;
}

function extractCallablesInScope(
  cleaned: string,
  originalLines: readonly string[],
  lineStarts: readonly number[],
  scopeStart: number,
  scopeEnd: number,
  filePath: string,
  parentName: string | undefined,
  symbols: DartAstSymbol[],
): void {
  const scopeText = cleaned.slice(scopeStart, scopeEnd);
  let i = 0;
  let braceDepth = 0;

  while (i < scopeText.length) {
    const ch = scopeText[i] ?? "";
    if (ch === "{") {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      continue;
    }
    if (braceDepth !== 0) {
      i += 1;
      continue;
    }

    // Look for identifier optionally followed by `<...>` type params and `(...)`.
    const absOffset = scopeStart + i;
    const prev = scopeText[i - 1] ?? " ";
    if (/[A-Za-z_$]/.test(ch) && !/[A-Za-z0-9_$]/.test(prev)) {
      const identMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(scopeText.slice(i));
      if (!identMatch?.[1]) {
        i += 1;
        continue;
      }
      const ident = identMatch[1];
      if (DART_CONTROL_KEYWORDS.has(ident)) {
        i += ident.length;
        continue;
      }

      let cursor = absOffset + ident.length;
      while (cursor < scopeEnd && /\s/.test(cleaned[cursor] ?? "")) {
        cursor += 1;
      }

      // Skip getter/setter bodies without parentheses: `Type get foo => ...` or `Type get foo { ... }`
      const prevLineStart = cleaned.lastIndexOf("\n", absOffset - 1) + 1;
      const linePrefix = cleaned.slice(prevLineStart, absOffset).trim();
      const isGetter = /\bget$/.test(linePrefix);
      const isSetter = /\bset$/.test(linePrefix);

      if (isGetter && (cleaned[cursor] === "{" || cleaned.startsWith("=>", cursor))) {
        const bodyRange = extractBodyRange(cleaned, cursor);
        if (bodyRange) {
          const startLine = offsetToLine(lineStarts, absOffset);
          const endLine = offsetToLine(lineStarts, bodyRange.endOffset);
          const bodyText = cleaned.slice(bodyRange.bodyStart, bodyRange.bodyEnd);
          const isPrivate = ident.startsWith("_");
          symbols.push({
            id: `${filePath}:${parentName ? `${parentName}.` : ""}${ident}:${startLine}`,
            name: ident,
            kind: "property",
            visibility: isPrivate ? "private" : "public",
            isExported: !isPrivate,
            ...(parentName ? { parentName } : {}),
            startLine,
            endLine,
            parameters: [],
            cyclomaticComplexity: countCyclomaticComplexity(bodyText),
          });
          i = bodyRange.endOffset - scopeStart + 1;
          continue;
        }
      }

      // Optional generic type parameters `<T, U>`
      if (cleaned[cursor] === "<") {
        let angleDepth = 1;
        cursor += 1;
        while (cursor < scopeEnd && angleDepth > 0) {
          const ac = cleaned[cursor] ?? "";
          if (ac === "<") angleDepth += 1;
          else if (ac === ">") angleDepth -= 1;
          cursor += 1;
        }
        while (cursor < scopeEnd && /\s/.test(cleaned[cursor] ?? "")) {
          cursor += 1;
        }
      }

      // Optional named constructor `ClassName.named(...)`
      let fullName = ident;
      if (parentName && ident === parentName && cleaned[cursor] === ".") {
        const ctorMatch = /^\.([A-Za-z_$][A-Za-z0-9_$]*)/.exec(cleaned.slice(cursor));
        if (ctorMatch?.[1]) {
          fullName = `${ident}.${ctorMatch[1]}`;
          cursor += ctorMatch[0].length;
          while (cursor < scopeEnd && /\s/.test(cleaned[cursor] ?? "")) {
            cursor += 1;
          }
        }
      }

      if (cleaned[cursor] === "(") {
        const closeParen = findMatchingParen(cleaned, cursor);
        if (closeParen !== -1) {
          const bodyRange = extractBodyRange(cleaned, closeParen + 1);
          if (bodyRange) {
            const rawParams = cleaned.slice(cursor + 1, closeParen);
            const startLine = offsetToLine(lineStarts, absOffset);
            const endLine = offsetToLine(lineStarts, bodyRange.endOffset);
            const bodyText = cleaned.slice(bodyRange.bodyStart, bodyRange.bodyEnd);
            const isCtor =
              parentName !== undefined &&
              (fullName === parentName || fullName.startsWith(`${parentName}.`));
            const kind: SymbolKind = isCtor
              ? "constructor"
              : isSetter
                ? "property"
                : parentName !== undefined
                  ? "method"
                  : "function";
            const isPrivate = fullName.startsWith("_") || (isCtor && fullName.includes("._"));
            const parentIsPrivate = parentName?.startsWith("_") ?? false;
            const symbolLine = originalLines[startLine - 1] ?? "";
            if (!/^\s*return\s+/.test(symbolLine)) {
              symbols.push({
                id: `${filePath}:${parentName && !isCtor ? `${parentName}.` : ""}${fullName}:${startLine}`,
                name: fullName,
                kind,
                visibility: isPrivate || parentIsPrivate ? "private" : "public",
                isExported: !isPrivate && !parentIsPrivate,
                ...(parentName ? { parentName } : {}),
                startLine,
                endLine,
                parameters: parseParameterNames(rawParams),
                cyclomaticComplexity: countCyclomaticComplexity(bodyText),
              });
            }
            i = bodyRange.endOffset - scopeStart + 1;
            continue;
          }
        }
      }

      i += ident.length;
      continue;
    }

    i += 1;
  }
}

/**
 * Zero-SDK pure TypeScript parser for Dart source files.
 * Extracts classes/mixins/extensions/enums, functions/methods/constructors/getters/setters,
 * cyclomatic complexity, error-handling paths, and branch locations.
 */
export function extractDartAst(filePath: string, sourceText: string): DartAstFileResult {
  const normalized = sourceText.replace(/\r\n/g, "\n");
  const originalLines = normalized.split("\n");
  const cleaned = stripDartCommentsAndStrings(normalized);
  const lineStarts = buildLineStarts(cleaned);

  const symbols: DartAstSymbol[] = [];
  const classRanges: Array<{ name: string; start: number; end: number }> = [];

  // 1. Extract top-level classes, mixins, enums, and extensions.
  const typeRe =
    /(?:^|\n)[ \t]*(?:(?:abstract|base|final|interface|sealed|mixin)[ \t]+)*(class|mixin|enum|extension)[ \t]+([A-Za-z_$][A-Za-z0-9_$]*)/g;
  for (const match of cleaned.matchAll(typeRe)) {
    const typeName = match[2];
    const matchIndex = match.index ?? 0;
    if (!typeName) {
      continue;
    }
    const declOffset = matchIndex + match[0].indexOf(match[1] ?? typeName);
    const braceIdx = cleaned.indexOf("{", declOffset);
    if (braceIdx === -1) {
      continue;
    }
    // Guard against matching a semicolon-terminated declaration before the next class.
    const semiIdx = cleaned.indexOf(";", declOffset);
    if (semiIdx !== -1 && semiIdx < braceIdx) {
      continue;
    }
    const closeIdx = findMatchingBrace(cleaned, braceIdx);
    if (closeIdx === -1) {
      continue;
    }

    const startLine = offsetToLine(lineStarts, declOffset);
    const endLine = offsetToLine(lineStarts, closeIdx);
    const isPrivate = typeName.startsWith("_");
    symbols.push({
      id: `${filePath}:${typeName}:${startLine}`,
      name: typeName,
      kind: "class",
      visibility: isPrivate ? "private" : "public",
      isExported: !isPrivate,
      startLine,
      endLine,
      parameters: [],
      cyclomaticComplexity: 1,
    });
    classRanges.push({ name: typeName, start: braceIdx + 1, end: closeIdx });

    extractCallablesInScope(
      cleaned,
      originalLines,
      lineStarts,
      braceIdx + 1,
      closeIdx,
      filePath,
      typeName,
      symbols,
    );
  }

  // 2. Extract top-level functions (skipping offsets inside class bodies).
  extractCallablesInScope(
    cleaned,
    originalLines,
    lineStarts,
    0,
    cleaned.length,
    filePath,
    undefined,
    symbols,
  );
  // Deduplicate any symbol discovered inside a class body during top-level scan.
  const seenIds = new Set<string>();
  const dedupedSymbols: DartAstSymbol[] = [];
  for (const sym of symbols) {
    if (!seenIds.has(sym.id)) {
      seenIds.add(sym.id);
      dedupedSymbols.push(sym);
    }
  }
  dedupedSymbols.sort((a, b) =>
    a.startLine !== b.startLine ? a.startLine - b.startLine : a.id.localeCompare(b.id),
  );

  // 3. Extract error paths & branch locations.
  const errorPaths: DartErrorPath[] = [];
  const branches: DartBranchLocation[] = [];

  const attachErrorPath = (entry: Omit<DartErrorPath, "symbolId" | "symbolName">): void => {
    const owner = findEnclosingCallable(dedupedSymbols, entry.startLine);
    errorPaths.push({
      ...entry,
      ...(owner ? { symbolId: owner.id, symbolName: owner.name } : {}),
    });
  };

  // `on FooException catch (e) { ... }` or `catch (e) { ... }`
  const catchRe = /(?:on\s+([A-Za-z_$][A-Za-z0-9_$.]*)\s+)?catch\s*\([^)]*\)\s*\{/g;
  for (const match of cleaned.matchAll(catchRe)) {
    const idx = match.index ?? 0;
    const braceOpen = idx + match[0].length - 1;
    const braceClose = findMatchingBrace(cleaned, braceOpen);
    const startLine = offsetToLine(lineStarts, idx);
    const endLine = braceClose === -1 ? startLine : offsetToLine(lineStarts, braceClose);
    const bodyStartLine = offsetToLine(lineStarts, braceOpen + 1);
    const exceptionType = match[1];
    attachErrorPath({
      id: `${filePath}:err:catch:${startLine}`,
      kind: "catch",
      startLine,
      endLine,
      bodyStartLine,
      bodyEndLine: endLine,
      ...(exceptionType ? { exceptionType } : {}),
      expression: (originalLines[startLine - 1] ?? "").trim(),
    });
    branches.push({
      id: `${filePath}:br:catch:${startLine}`,
      line: startLine,
      kind: "catch",
      expression: (originalLines[startLine - 1] ?? "").trim(),
    });
  }

  // `on FooException { ... }` without explicit `catch (...)`
  const onOnlyRe = /\bon\s+([A-Za-z_$][A-Za-z0-9_$.]*)\s*\{/g;
  for (const match of cleaned.matchAll(onOnlyRe)) {
    const idx = match.index ?? 0;
    const braceOpen = idx + match[0].length - 1;
    const braceClose = findMatchingBrace(cleaned, braceOpen);
    const startLine = offsetToLine(lineStarts, idx);
    const endLine = braceClose === -1 ? startLine : offsetToLine(lineStarts, braceClose);
    attachErrorPath({
      id: `${filePath}:err:on:${startLine}`,
      kind: "catch",
      startLine,
      endLine,
      bodyStartLine: offsetToLine(lineStarts, braceOpen + 1),
      bodyEndLine: endLine,
      exceptionType: match[1],
      expression: (originalLines[startLine - 1] ?? "").trim(),
    });
  }

  // `throw ...;` and `rethrow;`
  const throwRe = /\b(throw\b|rethrow\b)/g;
  for (const match of cleaned.matchAll(throwRe)) {
    const idx = match.index ?? 0;
    const startLine = offsetToLine(lineStarts, idx);
    const semiIdx = cleaned.indexOf(";", idx);
    const endLine =
      semiIdx === -1 ? startLine : Math.min(startLine + 3, offsetToLine(lineStarts, semiIdx));
    attachErrorPath({
      id: `${filePath}:err:throw:${startLine}:${idx}`,
      kind: "throw",
      startLine,
      endLine,
      expression: (originalLines[startLine - 1] ?? "").trim(),
    });
  }

  // `.catchError(` / `.onError(`
  const futureCatchRe = /\.(?:catchError|onError)\s*\(/g;
  for (const match of cleaned.matchAll(futureCatchRe)) {
    const idx = match.index ?? 0;
    const openParen = idx + match[0].length - 1;
    const closeParen = findMatchingParen(cleaned, openParen);
    const startLine = offsetToLine(lineStarts, idx);
    const endLine = closeParen === -1 ? startLine : offsetToLine(lineStarts, closeParen);
    attachErrorPath({
      id: `${filePath}:err:promise-catch:${startLine}`,
      kind: "promise-catch",
      startLine,
      endLine,
      bodyStartLine: startLine,
      bodyEndLine: endLine,
      expression: (originalLines[startLine - 1] ?? "").trim(),
    });
  }

  // `if (...)` branches and guard clauses (`if (...) { return/throw ...; }`)
  const ifRe = /\bif\s*\(/g;
  for (const match of cleaned.matchAll(ifRe)) {
    const idx = match.index ?? 0;
    const openParen = idx + match[0].length - 1;
    const closeParen = findMatchingParen(cleaned, openParen);
    if (closeParen === -1) {
      continue;
    }
    const line = offsetToLine(lineStarts, idx);
    let after = closeParen + 1;
    while (after < cleaned.length && /\s/.test(cleaned[after] ?? "")) {
      after += 1;
    }
    let isGuard = false;
    let endLine = line;
    if (cleaned[after] === "{") {
      const closeBrace = findMatchingBrace(cleaned, after);
      if (closeBrace !== -1) {
        const body = cleaned.slice(after + 1, closeBrace).trim();
        isGuard = /^(?:throw\b|return\b)/.test(body) && body.split(";").length <= 2;
        endLine = offsetToLine(lineStarts, closeBrace);
      }
    } else {
      const semi = cleaned.indexOf(";", after);
      if (semi !== -1) {
        const stmt = cleaned.slice(after, semi).trim();
        isGuard = /^(?:throw\b|return\b)/.test(stmt);
        endLine = offsetToLine(lineStarts, semi);
      }
    }

    const expr = (originalLines[line - 1] ?? "").trim();
    branches.push({
      id: `${filePath}:br:${isGuard ? "guard" : "if"}:${line}:${idx}`,
      line,
      kind: isGuard ? "guard" : "if",
      expression: expr,
    });
    if (isGuard) {
      attachErrorPath({
        id: `${filePath}:err:guard:${line}:${idx}`,
        kind: "guard",
        startLine: line,
        endLine,
        expression: expr,
      });
    }
  }

  // `switch (`
  for (const match of cleaned.matchAll(/\bswitch\s*\(/g)) {
    const idx = match.index ?? 0;
    const line = offsetToLine(lineStarts, idx);
    branches.push({
      id: `${filePath}:br:switch:${line}:${idx}`,
      line,
      kind: "switch",
      expression: (originalLines[line - 1] ?? "").trim(),
    });
  }

  // Logical `&&`, `||`, and null-coalescing `??`
  for (const match of cleaned.matchAll(/&&|\|\||\?\?/g)) {
    const idx = match.index ?? 0;
    const op = match[0];
    const line = offsetToLine(lineStarts, idx);
    branches.push({
      id: `${filePath}:br:op:${line}:${idx}`,
      line,
      kind: op === "&&" ? "logical-and" : op === "||" ? "logical-or" : "nullish-coalescing",
      expression: (originalLines[line - 1] ?? "").trim(),
    });
  }

  // Avoid unused var warnings for classRanges (kept clear for debugging clarity)
  void classRanges;

  return {
    filePath,
    symbols: dedupedSymbols,
    errorPaths,
    branches,
  };
}
