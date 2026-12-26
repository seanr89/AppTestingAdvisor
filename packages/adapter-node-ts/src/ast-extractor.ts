import type { BranchKind } from "@ata/shared";
import ts from "typescript";

/**
 * Symbol kind emitted by the TypeScript AST extractor.
 */
export type AstSymbolKind = "function" | "method" | "endpoint" | "class";

/**
 * Symbol visibility emitted by the TypeScript AST extractor.
 */
export type AstSymbolVisibility = "public" | "internal";

/**
 * Branch expression kind extracted from the TypeScript AST.
 */
export type AstBranchKind = "if" | "ternary" | "logical" | "nullish" | "switch" | "guard" | "catch";

/**
 * Error-handling or guard construct extracted from the TypeScript AST.
 */
export type AstErrorPathKind = "catch" | "throw" | "promise-catch" | "guard";

/**
 * Extracted symbol metadata from a single TypeScript/JavaScript source file.
 */
export interface AstSymbolInfo {
  id: string;
  name: string;
  kind: AstSymbolKind;
  visibility: AstSymbolVisibility;
  isExported: boolean;
  isEndpoint: boolean;
  route?: string;
  httpMethod?: string;
  parentName?: string;
  /** 1-indexed start line. */
  startLine: number;
  /** 1-indexed end line. */
  endLine: number;
  /** 1-indexed start column. */
  startColumn: number;
  /** 1-indexed end column. */
  endColumn: number;
  parameters: string[];
  cyclomaticComplexity: number;
}

/**
 * Extracted branch expression node with exact 1-indexed line/column spans.
 */
export interface AstBranchNode {
  id: string;
  kind: AstBranchKind;
  /** Compatible `@ata/shared` `BranchKind` for direct `BranchSpan` reconciliation. */
  sharedKind: BranchKind;
  /** Operator token when applicable (`&&`, `||`, `??`, `?.`, `?:`, `if`, `switch`, etc.). */
  operator?: string;
  /** Short single-line expression snippet for human-readable advisories. */
  expression: string;
  /** 1-indexed start line. */
  line: number;
  /** 1-indexed end line. */
  endLine: number;
  /** 1-indexed start column. */
  column: number;
  /** 1-indexed end column. */
  endColumn: number;
  symbolId?: string;
  symbolName?: string;
  /** Number of switch cases when `kind === "switch"`. */
  caseCount?: number;
}

/**
 * Extracted error path (`catch`, `throw`, `.catch()`) or guard clause.
 */
export interface AstErrorPath {
  id: string;
  kind: AstErrorPathKind;
  /** 1-indexed start line of the construct. */
  startLine: number;
  /** 1-indexed end line of the construct. */
  endLine: number;
  /** 1-indexed start column. */
  column: number;
  /** 1-indexed end column. */
  endColumn: number;
  /** 1-indexed start line of the inner body (e.g. `.catch()` callback body). */
  bodyStartLine?: number;
  /** 1-indexed end line of the inner body (e.g. `.catch()` callback body). */
  bodyEndLine?: number;
  expression: string;
  symbolId?: string;
  symbolName?: string;
}

/**
 * Full AST extraction result for one TypeScript/JavaScript source file.
 */
export interface AstFileResult {
  filePath: string;
  language: "typescript" | "javascript";
  symbols: AstSymbolInfo[];
  branches: AstBranchNode[];
  errorPaths: AstErrorPath[];
  parseErrorCount: number;
}

const HTTP_ROUTE_METHODS = new Set([
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "options",
  "head",
  "all",
]);

const NEXTJS_ROUTE_HANDLERS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]);

const ROUTER_OBJECT_HINT = /(?:^|[^a-z])(?:app|router|server|fastify|api|hono|route)(?:$|[^a-z])/i;

function getScriptKind(filePath: string): {
  scriptKind: ts.ScriptKind;
  language: "typescript" | "javascript";
} {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) {
    return { scriptKind: ts.ScriptKind.TSX, language: "typescript" };
  }
  if (lower.endsWith(".jsx")) {
    return { scriptKind: ts.ScriptKind.JSX, language: "javascript" };
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return { scriptKind: ts.ScriptKind.JS, language: "javascript" };
  }
  return { scriptKind: ts.ScriptKind.TS, language: "typescript" };
}

function getLineCol(sourceFile: ts.SourceFile, position: number): { line: number; column: number } {
  const lc = sourceFile.getLineAndCharacterOfPosition(position);
  return { line: lc.line + 1, column: lc.character + 1 };
}

function getNodeSpan(
  sourceFile: ts.SourceFile,
  node: ts.Node,
): { startLine: number; endLine: number; startColumn: number; endColumn: number } {
  const start = getLineCol(sourceFile, node.getStart(sourceFile));
  const end = getLineCol(sourceFile, node.getEnd());
  return {
    startLine: start.line,
    endLine: end.line,
    startColumn: start.column,
    endColumn: end.column,
  };
}

function compactSnippet(sourceFile: ts.SourceFile, node: ts.Node, maxLength = 80): string {
  const text = node.getText(sourceFile).replace(/\s+/g, " ").trim();
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 3)}...`;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }
  const modifiers = ts.getModifiers(node);
  return modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function getMemberVisibility(node: ts.ClassElement): AstSymbolVisibility {
  if (ts.canHaveModifiers(node)) {
    const modifiers = ts.getModifiers(node);
    if (
      modifiers?.some(
        (m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword,
      )
    ) {
      return "internal";
    }
  }
  if (node.name !== undefined && ts.isPrivateIdentifier(node.name)) {
    return "internal";
  }
  return "public";
}

function extractParameters(
  sourceFile: ts.SourceFile,
  params: ts.NodeArray<ts.ParameterDeclaration>,
): string[] {
  return params.map((param) => param.name.getText(sourceFile).trim());
}

function isEarlyExitStatement(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) {
    return true;
  }
  if (ts.isBlock(stmt) && stmt.statements.length > 0) {
    const last = stmt.statements[stmt.statements.length - 1];
    if (last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last))) {
      return stmt.statements.length <= 2;
    }
  }
  return false;
}

function isGuardIfStatement(node: ts.IfStatement): boolean {
  return node.elseStatement === undefined && isEarlyExitStatement(node.thenStatement);
}

function isFunctionLikeVariableInitializer(
  init: ts.Expression | undefined,
): init is ts.ArrowFunction | ts.FunctionExpression {
  return init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init));
}

function extractStringLiteralText(expr: ts.Expression | undefined): string | undefined {
  if (expr === undefined) {
    return undefined;
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  return undefined;
}

function detectRouteRegistration(
  sourceFile: ts.SourceFile,
  call: ts.CallExpression,
): {
  httpMethod: string;
  route: string;
  handler?: ts.ArrowFunction | ts.FunctionExpression;
} | null {
  if (!ts.isPropertyAccessExpression(call.expression)) {
    return null;
  }

  const methodName = call.expression.name.text.toLowerCase();
  if (!HTTP_ROUTE_METHODS.has(methodName)) {
    return null;
  }

  const receiverText = call.expression.expression.getText(sourceFile);
  if (!ROUTER_OBJECT_HINT.test(receiverText)) {
    return null;
  }

  const firstArg = call.arguments[0];
  const route = extractStringLiteralText(firstArg);
  if (route === undefined || call.arguments.length < 2) {
    return null;
  }

  // Last argument is typically the route handler callback in Express/Fastify/Hono.
  const lastArg = call.arguments[call.arguments.length - 1];
  const handler = isFunctionLikeVariableInitializer(lastArg) ? lastArg : undefined;

  return {
    httpMethod: methodName.toUpperCase(),
    route,
    handler,
  };
}

function detectOptionalChain(node: ts.Node): boolean {
  return (
    (ts.isPropertyAccessExpression(node) && node.questionDotToken !== undefined) ||
    (ts.isElementAccessExpression(node) && node.questionDotToken !== undefined) ||
    (ts.isCallExpression(node) && node.questionDotToken !== undefined)
  );
}

interface ExtractionContext {
  sourceFile: ts.SourceFile;
  filePath: string;
  symbols: AstSymbolInfo[];
  branches: AstBranchNode[];
  errorPaths: AstErrorPath[];
  symbolCounter: number;
  branchCounter: number;
  errorCounter: number;
  exportedNames: Set<string>;
}

function collectExplicitExports(sourceFile: ts.SourceFile): Set<string> {
  const exported = new Set<string>();
  for (const stmt of sourceFile.statements) {
    if (
      ts.isExportDeclaration(stmt) &&
      stmt.exportClause !== undefined &&
      ts.isNamedExports(stmt.exportClause)
    ) {
      for (const spec of stmt.exportClause.elements) {
        exported.add(spec.propertyName?.text ?? spec.name.text);
      }
    } else if (ts.isExportAssignment(stmt) && ts.isIdentifier(stmt.expression)) {
      exported.add(stmt.expression.text);
    }
  }
  return exported;
}

function nextSymbolId(ctx: ExtractionContext, name: string, startLine: number): string {
  ctx.symbolCounter += 1;
  return `${ctx.filePath}:sym:${name}:${startLine}`;
}

function nextBranchId(ctx: ExtractionContext, line: number): string {
  ctx.branchCounter += 1;
  return `${ctx.filePath}:astb:${line}:${ctx.branchCounter}`;
}

function nextErrorId(ctx: ExtractionContext, kind: AstErrorPathKind, line: number): string {
  ctx.errorCounter += 1;
  return `${ctx.filePath}:err:${kind}:${line}:${ctx.errorCounter}`;
}

/**
 * Traverses the subtree of a symbol body (stopping at nested class/method declarations
 * that are extracted separately) to compute cyclomatic complexity, branch nodes, and error paths.
 */
function inspectBody(
  ctx: ExtractionContext,
  rootNode: ts.Node,
  ownerSymbol: AstSymbolInfo | null,
  skipRoot: boolean,
): number {
  let complexity = 1;

  const recordBranch = (
    node: ts.Node,
    kind: AstBranchKind,
    sharedKind: BranchKind,
    operator?: string,
    extra?: Partial<Pick<AstBranchNode, "caseCount" | "expression">>,
  ): void => {
    const span = getNodeSpan(ctx.sourceFile, node);
    const branch: AstBranchNode = {
      id: nextBranchId(ctx, span.startLine),
      kind,
      sharedKind,
      expression: extra?.expression ?? compactSnippet(ctx.sourceFile, node),
      line: span.startLine,
      endLine: span.endLine,
      column: span.startColumn,
      endColumn: span.endColumn,
    };
    if (operator !== undefined) {
      branch.operator = operator;
    }
    if (ownerSymbol !== null) {
      branch.symbolId = ownerSymbol.id;
      branch.symbolName = ownerSymbol.name;
    }
    if (extra?.caseCount !== undefined) {
      branch.caseCount = extra.caseCount;
    }
    ctx.branches.push(branch);
  };

  const recordErrorPath = (node: ts.Node, kind: AstErrorPathKind, bodyNode?: ts.Node): void => {
    const span = getNodeSpan(ctx.sourceFile, node);
    const errPath: AstErrorPath = {
      id: nextErrorId(ctx, kind, span.startLine),
      kind,
      startLine: span.startLine,
      endLine: span.endLine,
      column: span.startColumn,
      endColumn: span.endColumn,
      expression: compactSnippet(ctx.sourceFile, node),
    };
    if (bodyNode !== undefined) {
      const bodySpan = getNodeSpan(ctx.sourceFile, bodyNode);
      errPath.bodyStartLine = bodySpan.startLine;
      errPath.bodyEndLine = bodySpan.endLine;
    }
    if (ownerSymbol !== null) {
      errPath.symbolId = ownerSymbol.id;
      errPath.symbolName = ownerSymbol.name;
    }
    ctx.errorPaths.push(errPath);
  };

  const walk = (node: ts.Node): void => {
    if (node !== rootNode) {
      // Do not descend into separate nested declarations (handled by outer traversal).
      if (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node)) {
        return;
      }
      // Do not descend into inline HTTP route handlers registered inside a setup function.
      if (ts.isCallExpression(node)) {
        const route = detectRouteRegistration(ctx.sourceFile, node);
        if (route?.handler !== undefined) {
          return;
        }
      }
    }

    if (ts.isIfStatement(node)) {
      complexity += 1;
      if (isGuardIfStatement(node)) {
        recordBranch(node, "guard", "guard", "if-guard");
        recordErrorPath(node, "guard", node.thenStatement);
      } else {
        recordBranch(node, "if", "if", "if");
      }
    } else if (ts.isConditionalExpression(node)) {
      complexity += 1;
      recordBranch(node, "ternary", "ternary", "?:");
    } else if (ts.isBinaryExpression(node)) {
      const opKind = node.operatorToken.kind;
      if (opKind === ts.SyntaxKind.AmpersandAmpersandToken) {
        complexity += 1;
        recordBranch(node, "logical", "logical-and", "&&");
      } else if (opKind === ts.SyntaxKind.BarBarToken) {
        complexity += 1;
        recordBranch(node, "logical", "logical-or", "||");
      } else if (opKind === ts.SyntaxKind.QuestionQuestionToken) {
        complexity += 1;
        recordBranch(node, "nullish", "nullish-coalescing", "??");
      }
    } else if (detectOptionalChain(node)) {
      recordBranch(node, "nullish", "optional-chaining", "?.");
    } else if (ts.isSwitchStatement(node)) {
      const caseCount = node.caseBlock.clauses.filter(ts.isCaseClause).length;
      recordBranch(node, "switch", "switch", "switch", { caseCount });
    } else if (ts.isCaseClause(node)) {
      complexity += 1;
    } else if (
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      complexity += 1;
    } else if (ts.isCatchClause(node)) {
      complexity += 1;
      recordBranch(node, "catch", "catch", "catch");
      recordErrorPath(node, "catch", node.block);
    } else if (ts.isThrowStatement(node)) {
      recordErrorPath(node, "throw");
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "catch" &&
      node.arguments.length >= 1
    ) {
      const callback = node.arguments[0];
      const bodyNode =
        callback !== undefined &&
        (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))
          ? callback.body
          : callback;
      recordErrorPath(node, "promise-catch", bodyNode);
    }

    ts.forEachChild(node, walk);
  };

  if (skipRoot) {
    ts.forEachChild(rootNode, walk);
  } else {
    walk(rootNode);
  }

  return complexity;
}

function addFunctionSymbol(
  ctx: ExtractionContext,
  node: ts.Node,
  name: string,
  params: ts.NodeArray<ts.ParameterDeclaration>,
  body: ts.Node | undefined,
  options: {
    kind: AstSymbolKind;
    visibility: AstSymbolVisibility;
    isExported: boolean;
    isEndpoint: boolean;
    route?: string;
    httpMethod?: string;
    parentName?: string;
    spanNode?: ts.Node;
  },
): AstSymbolInfo {
  const span = getNodeSpan(ctx.sourceFile, options.spanNode ?? node);
  const symbol: AstSymbolInfo = {
    id: nextSymbolId(
      ctx,
      options.parentName ? `${options.parentName}.${name}` : name,
      span.startLine,
    ),
    name,
    kind: options.kind,
    visibility: options.visibility,
    isExported: options.isExported,
    isEndpoint: options.isEndpoint,
    startLine: span.startLine,
    endLine: span.endLine,
    startColumn: span.startColumn,
    endColumn: span.endColumn,
    parameters: extractParameters(ctx.sourceFile, params),
    cyclomaticComplexity: 1,
  };
  if (options.route !== undefined) {
    symbol.route = options.route;
  }
  if (options.httpMethod !== undefined) {
    symbol.httpMethod = options.httpMethod;
  }
  if (options.parentName !== undefined) {
    symbol.parentName = options.parentName;
  }

  ctx.symbols.push(symbol);
  if (body !== undefined) {
    symbol.cyclomaticComplexity = inspectBody(ctx, body, symbol, false);
  }
  return symbol;
}

function visitTopLevel(ctx: ExtractionContext, node: ts.Node): void {
  // Function declaration
  if (ts.isFunctionDeclaration(node)) {
    const name = node.name?.text ?? "default";
    const isExported = hasExportModifier(node) || ctx.exportedNames.has(name);
    const isNextRoute = isExported && NEXTJS_ROUTE_HANDLERS.has(name);

    addFunctionSymbol(ctx, node, name, node.parameters, node.body, {
      kind: isNextRoute ? "endpoint" : "function",
      visibility: isExported ? "public" : "internal",
      isExported,
      isEndpoint: isNextRoute,
      httpMethod: isNextRoute ? name : undefined,
    });
    return;
  }

  // Class declaration + methods
  if (ts.isClassDeclaration(node)) {
    const className = node.name?.text ?? "AnonymousClass";
    const isExported = hasExportModifier(node) || ctx.exportedNames.has(className);
    const span = getNodeSpan(ctx.sourceFile, node);

    const classSymbol: AstSymbolInfo = {
      id: nextSymbolId(ctx, className, span.startLine),
      name: className,
      kind: "class",
      visibility: isExported ? "public" : "internal",
      isExported,
      isEndpoint: false,
      startLine: span.startLine,
      endLine: span.endLine,
      startColumn: span.startColumn,
      endColumn: span.endColumn,
      parameters: [],
      cyclomaticComplexity: 1,
    };
    ctx.symbols.push(classSymbol);

    for (const member of node.members) {
      if (ts.isMethodDeclaration(member)) {
        const methodName = member.name.getText(ctx.sourceFile);
        const vis = getMemberVisibility(member);
        addFunctionSymbol(ctx, member, methodName, member.parameters, member.body, {
          kind: "method",
          visibility: vis,
          isExported: isExported && vis === "public",
          isEndpoint: false,
          parentName: className,
        });
      } else if (ts.isConstructorDeclaration(member)) {
        addFunctionSymbol(ctx, member, "constructor", member.parameters, member.body, {
          kind: "method",
          visibility: getMemberVisibility(member),
          isExported,
          isEndpoint: false,
          parentName: className,
        });
      } else if (
        ts.isPropertyDeclaration(member) &&
        isFunctionLikeVariableInitializer(member.initializer)
      ) {
        const propName = member.name.getText(ctx.sourceFile);
        const vis = getMemberVisibility(member);
        addFunctionSymbol(
          ctx,
          member,
          propName,
          member.initializer.parameters,
          member.initializer.body,
          {
            kind: "method",
            visibility: vis,
            isExported: isExported && vis === "public",
            isEndpoint: false,
            parentName: className,
          },
        );
      }
    }
    return;
  }

  // Variable statements containing arrow functions / function expressions
  if (ts.isVariableStatement(node)) {
    const isStmtExported = hasExportModifier(node);
    for (const decl of node.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name)) {
        continue;
      }
      if (isFunctionLikeVariableInitializer(decl.initializer)) {
        const name = decl.name.text;
        const isExported = isStmtExported || ctx.exportedNames.has(name);
        const isNextRoute = isExported && NEXTJS_ROUTE_HANDLERS.has(name);

        addFunctionSymbol(
          ctx,
          decl.initializer,
          name,
          decl.initializer.parameters,
          decl.initializer.body,
          {
            kind: isNextRoute ? "endpoint" : "function",
            visibility: isExported ? "public" : "internal",
            isExported,
            isEndpoint: isNextRoute,
            httpMethod: isNextRoute ? name : undefined,
            spanNode: node,
          },
        );
      }
    }
    return;
  }

  // HTTP route registrations (Express / Fastify / Hono: app.get('/path', handler))
  if (ts.isCallExpression(node)) {
    const route = detectRouteRegistration(ctx.sourceFile, node);
    if (route !== null) {
      const endpointName = `${route.httpMethod} ${route.route}`;
      const handler = route.handler;
      addFunctionSymbol(
        ctx,
        node,
        endpointName,
        handler?.parameters ?? ts.factory.createNodeArray(),
        handler?.body,
        {
          kind: "endpoint",
          visibility: "public",
          isExported: true,
          isEndpoint: true,
          route: route.route,
          httpMethod: route.httpMethod,
          spanNode: node,
        },
      );
      return;
    }
  }

  ts.forEachChild(node, (child) => visitTopLevel(ctx, child));
}

/**
 * Extracts symbols, cyclomatic complexity, error/guard paths, and branch expression nodes
 * from a single TypeScript or JavaScript source file using `ts.createSourceFile`
 * (syntax-only pass, zero type-checking / Program overhead).
 */
export function extractTypeScriptAst(filePath: string, sourceText: string): AstFileResult {
  const { scriptKind, language } = getScriptKind(filePath);
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );

  // Accessing parseDiagnostics is available internally without running a type-checker.
  const diagnostics = (sourceFile as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] })
    .parseDiagnostics;

  const ctx: ExtractionContext = {
    sourceFile,
    filePath,
    symbols: [],
    branches: [],
    errorPaths: [],
    symbolCounter: 0,
    branchCounter: 0,
    errorCounter: 0,
    exportedNames: collectExplicitExports(sourceFile),
  };

  visitTopLevel(ctx, sourceFile);

  // Preserve source order for deterministic output.
  ctx.symbols.sort((a, b) => a.startLine - b.startLine || a.startColumn - b.startColumn);
  ctx.branches.sort((a, b) => a.line - b.line || a.column - b.column);
  ctx.errorPaths.sort((a, b) => a.startLine - b.startLine || a.column - b.column);

  return {
    filePath,
    language,
    symbols: ctx.symbols,
    branches: ctx.branches,
    errorPaths: ctx.errorPaths,
    parseErrorCount: diagnostics?.length ?? 0,
  };
}
