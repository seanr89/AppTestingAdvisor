import {
  buildBranchHitsFromPoints,
  mergeBranchPoints,
  mergeLineHits,
  summarizeBranches,
  summarizeLineHits,
} from "./coverage-math.js";
import type {
  CompilerGeneratedKind,
  DemangledTypeName,
  DotNetBranchHit,
  DotNetBranchPoint,
  DotNetMethodCoverage,
  HitMergeStrategy,
  RawDotNetMethodEntry,
} from "./types.js";

/**
 * Matches Roslyn state-machine nested class names like:
 * - `<ProcessAsync>d__0`
 * - `<GetItems>d__3`
 * - `<<ProcessAsync>b__0>d`
 * - `<FetchAsync>d__4`1`
 */
const STATE_MACHINE_CLASS_RE = /^<(.+)>d(?:__\d+(?:`\d+)?)?(?:`\d+)?$/;

/**
 * Matches Roslyn closure / display class names like:
 * - `<>c`
 * - `<>c__DisplayClass0_0`
 * - `<>c__DisplayClass12_1`
 */
const DISPLAY_CLASS_RE = /^<>c(?:__DisplayClass[\w\d_]+)?(?:`\d+)?$/;

/**
 * Matches Roslyn compiler-generated method names inside state machines, display classes,
 * lambdas, and local functions:
 * - `<ProcessAsync>b__0`
 * - `<ProcessAsync>b__0_1`
 * - `<Main>g__Helper|0_0`
 * - `<<ProcessAsync>b__0>d`
 * - `<GetItems>d__3`
 */
const COMPILER_METHOD_LAMBDA_RE = /^<([^>]+)>b__[\w\d_]+$/;
const COMPILER_METHOD_LOCAL_FN_RE = /^<([^>]+)>g__([^|]+)(?:\|[\w\d_]+)?$/;
const COMPILER_METHOD_STATE_RE = /^<([^>]+)>d(?:__\d+)?$/;
const NOISE_STATE_MACHINE_METHODS = new Set([
  "MoveNext",
  "SetStateMachine",
  "Dispose",
  ".ctor",
  ".cctor",
]);

/**
 * Parsed components of a Coverlet JSON method key:
 * `System.Void DotNetApi.OrderProcessor/<ProcessAsync>d__0::MoveNext()`
 */
export interface ParsedCoverletMethodKey {
  returnType: string;
  className: string;
  methodName: string;
  signature: string;
}

/**
 * Parses a Coverlet JSON full method signature key into return type, class name, method name,
 * and parameter signature.
 */
export function parseCoverletMethodKey(rawKey: string): ParsedCoverletMethodKey | null {
  const separatorIdx = rawKey.indexOf("::");
  if (separatorIdx === -1) {
    return null;
  }

  const left = rawKey.slice(0, separatorIdx).trim();
  const right = rawKey.slice(separatorIdx + 2).trim();

  const lastSpaceIdx = left.lastIndexOf(" ");
  const returnType = lastSpaceIdx === -1 ? "" : left.slice(0, lastSpaceIdx).trim();
  const className = lastSpaceIdx === -1 ? left : left.slice(lastSpaceIdx + 1).trim();

  const parenIdx = right.indexOf("(");
  const methodName = parenIdx === -1 ? right : right.slice(0, parenIdx).trim();
  const signature = parenIdx === -1 ? "" : right.slice(parenIdx).trim();

  if (className.length === 0 || methodName.length === 0) {
    return null;
  }

  return { returnType, className, methodName, signature };
}

/**
 * Recursively unwraps nested compiler-generated `<Owner>b__0`, `<Owner>g__Helper|0_0`,
 * or `<Owner>d__N` identifiers down to the original user-authored method name.
 */
function unwrapCompilerMethodName(name: string): {
  methodName: string;
  kind?: CompilerGeneratedKind;
} {
  let current = name.trim();
  let kind: CompilerGeneratedKind | undefined;

  for (let depth = 0; depth < 8; depth++) {
    const lambdaMatch = COMPILER_METHOD_LAMBDA_RE.exec(current);
    if (lambdaMatch?.[1]) {
      kind = kind ?? "lambda";
      current = lambdaMatch[1];
      continue;
    }

    const localFnMatch = COMPILER_METHOD_LOCAL_FN_RE.exec(current);
    if (localFnMatch?.[1]) {
      kind = kind ?? "local-function";
      current = localFnMatch[1];
      continue;
    }

    const stateMatch = COMPILER_METHOD_STATE_RE.exec(current);
    if (stateMatch?.[1]) {
      kind = kind ?? "async-state-machine";
      current = stateMatch[1];
      continue;
    }

    break;
  }

  return { methodName: current, kind };
}

/**
 * Extracts a short, unqualified type name from a namespace-qualified C# type name.
 */
export function extractShortTypeName(fullTypeName: string): string {
  const normalized = fullTypeName.replace(/\+/g, "/");
  const lastSegment = normalized.split("/").pop() ?? normalized;
  const lastDot = lastSegment.lastIndexOf(".");
  return lastDot === -1 ? lastSegment : lastSegment.slice(lastDot + 1);
}

/**
 * Demangles a single compiler-generated method name fragment extracted from a state machine
 * class name such as `System-IDisposable-Dispose` or `ProcessAsync`.
 */
function normalizeExtractedMethodName(rawName: string): string {
  const unwrapped = unwrapCompilerMethodName(rawName).methodName;
  // Explicit interface implementations can appear as `System-IDisposable-Dispose`.
  const lastDash = unwrapped.lastIndexOf("-");
  if (lastDash !== -1 && unwrapped.includes("-")) {
    return unwrapped.slice(lastDash + 1);
  }
  return unwrapped;
}

/**
 * Splits a C# nested type path on `/` or `+`, keeping `<...>` generic/state-machine segments intact.
 */
function splitNestedTypeSegments(rawType: string): string[] {
  const segments: string[] = [];
  let current = "";
  let angleDepth = 0;

  for (let i = 0; i < rawType.length; i++) {
    const ch = rawType[i] ?? "";
    if (ch === "<") {
      angleDepth += 1;
      current += ch;
    } else if (ch === ">") {
      angleDepth = Math.max(0, angleDepth - 1);
      current += ch;
    } else if ((ch === "/" || ch === "+") && angleDepth === 0) {
      if (current.length > 0) {
        segments.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }

  if (current.length > 0) {
    segments.push(current);
  }

  return segments;
}

function classifyStateMachineKind(methodName: string): CompilerGeneratedKind {
  if (/^Get(?:Items|Enumerator|AsyncEnumerator)\b/i.test(methodName)) {
    return "iterator-state-machine";
  }
  return "async-state-machine";
}

/**
 * Demangles a C# class name (and optional method name) from Cobertura XML or Coverlet JSON
 * back into its declaring parent type and method name.
 *
 * Handles:
 * - Async / iterator state machines: `OrderProcessor/<ProcessAsync>d__0`, `OrderProcessor+<GetItems>d__3`
 * - Combined class+method strings: `<FooAsync>d__12/MoveNext`, `OrderProcessor/<FooAsync>d__12/MoveNext`
 * - Display / closure classes: `OrderProcessor/<>c__DisplayClass0_0` with `<ProcessAsync>b__0`
 * - Static lambda caches: `OrderProcessor/<>c` with `<ProcessAsync>b__0_1`
 * - Local functions: `<Main>g__Helper|0_0`
 * - Nested state machines inside display classes: `OrderProcessor/<>c__DisplayClass0_0/<<ProcessAsync>b__0>d`
 */
export function demangleDotNetSymbol(
  originalClassName: string,
  originalMethodName?: string,
): DemangledTypeName {
  const trimmedClass = originalClassName.trim();
  const trimmedMethod = originalMethodName?.trim();

  const segments = splitNestedTypeSegments(trimmedClass);
  const ownerSegments: string[] = [];
  let inferredMethod: string | undefined;
  let inferredKind: CompilerGeneratedKind | undefined;
  let isCompilerGenerated = false;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i] ?? "";

    const stateMatch = STATE_MACHINE_CLASS_RE.exec(segment);
    if (stateMatch?.[1]) {
      isCompilerGenerated = true;
      const extracted = normalizeExtractedMethodName(stateMatch[1]);
      if (!inferredMethod) {
        inferredMethod = extracted;
      }
      if (!inferredKind) {
        inferredKind = classifyStateMachineKind(extracted);
      }
      continue;
    }

    if (DISPLAY_CLASS_RE.test(segment)) {
      isCompilerGenerated = true;
      inferredKind = inferredKind ?? "display-class";
      continue;
    }

    // Trailing `MoveNext` / `SetStateMachine` segment when class+method are combined
    // (e.g. `<FooAsync>d__12/MoveNext`).
    if (
      i === segments.length - 1 &&
      isCompilerGenerated &&
      NOISE_STATE_MACHINE_METHODS.has(segment)
    ) {
      continue;
    }

    ownerSegments.push(segment);
  }

  let methodName = trimmedMethod ?? "";
  let methodKind: CompilerGeneratedKind | undefined;

  if (methodName.length > 0) {
    const unwrapped = unwrapCompilerMethodName(methodName);
    if (unwrapped.kind !== undefined) {
      isCompilerGenerated = true;
      methodName = unwrapped.methodName;
      methodKind = unwrapped.kind;
    } else if (isCompilerGenerated && NOISE_STATE_MACHINE_METHODS.has(methodName)) {
      methodName = inferredMethod ?? methodName;
    }
  } else if (inferredMethod !== undefined) {
    methodName = inferredMethod;
  }

  // If the class itself was a display class and the method name was `<ProcessAsync>b__0`,
  // keep `display-class` as the kind; otherwise prefer the method's classification.
  const compilerGeneratedKind = isCompilerGenerated
    ? (inferredKind ?? methodKind ?? "other")
    : undefined;

  // If a top-level state machine had no declaring class (e.g. `<FooAsync>d__12/MoveNext`),
  // leave `declaringType` empty so callers can group by method name cleanly.
  const declaringType = ownerSegments.join(".");
  const shortTypeName = declaringType.length > 0 ? extractShortTypeName(declaringType) : "";
  const resolvedMethodName = methodName.length > 0 ? methodName : shortTypeName || trimmedClass;

  const displayName =
    shortTypeName.length > 0 ? `${shortTypeName}.${resolvedMethodName}` : resolvedMethodName;
  const fullName =
    declaringType.length > 0 ? `${declaringType}.${resolvedMethodName}` : resolvedMethodName;

  return {
    originalClassName: trimmedClass,
    ...(trimmedMethod !== undefined ? { originalMethodName: trimmedMethod } : {}),
    declaringType,
    shortTypeName,
    methodName: resolvedMethodName,
    displayName,
    fullName,
    isCompilerGenerated,
    ...(compilerGeneratedKind !== undefined ? { compilerGeneratedKind } : {}),
  };
}

/**
 * Convenience wrapper returning only the demangled parent type and method name string.
 */
export function demangleDotNetTypeName(className: string, methodName?: string): string {
  return demangleDotNetSymbol(className, methodName).displayName;
}

interface MethodAccumulator {
  declaringType: string;
  shortTypeName: string;
  name: string;
  displayName: string;
  fullName: string;
  signature?: string;
  complexity: number;
  hasComplexity: boolean;
  originalEntries: string[];
  isDemangled: boolean;
  lineHits: Record<number, number>;
  branchPoints: DotNetBranchPoint[];
}

/**
 * Folds compiler-generated C# state-machine, display-class, lambda, and local-function entries
 * back into their declaring parent method inside the **same source file**, deduplicating line and
 * branch totals without double-counting shared lines.
 */
export function foldDotNetMethodEntries(
  entries: readonly RawDotNetMethodEntry[],
  mergeStrategy: HitMergeStrategy = "sum",
): {
  methods: DotNetMethodCoverage[];
  lineHits: Record<number, number>;
  branches: DotNetBranchHit[];
  complexity?: number;
} {
  const byMethodKey = new Map<string, MethodAccumulator>();
  const fileLineHits: Record<number, number> = {};
  let fileBranchPoints: DotNetBranchPoint[] = [];

  for (const entry of entries) {
    const demangled = demangleDotNetSymbol(entry.className, entry.methodName);
    const key = `${demangled.declaringType}::${demangled.methodName}`;
    const rawEntryLabel = `${entry.className}::${entry.methodName}`;

    let acc = byMethodKey.get(key);
    if (!acc) {
      acc = {
        declaringType: demangled.declaringType,
        shortTypeName: demangled.shortTypeName,
        name: demangled.methodName,
        displayName: demangled.displayName,
        fullName: demangled.fullName,
        complexity: 0,
        hasComplexity: false,
        originalEntries: [],
        isDemangled: false,
        lineHits: {},
        branchPoints: [],
      };
      byMethodKey.set(key, acc);
    }

    if (!demangled.isCompilerGenerated && entry.signature && !acc.signature) {
      acc.signature = entry.signature;
    } else if (!acc.signature && entry.signature) {
      acc.signature = entry.signature;
    }

    if (entry.complexity !== undefined) {
      acc.complexity += entry.complexity;
      acc.hasComplexity = true;
    }

    if (!acc.originalEntries.includes(rawEntryLabel)) {
      acc.originalEntries.push(rawEntryLabel);
    }
    if (demangled.isCompilerGenerated) {
      acc.isDemangled = true;
    }

    mergeLineHits(acc.lineHits, entry.lineHits, mergeStrategy);
    acc.branchPoints = mergeBranchPoints(acc.branchPoints, entry.branchPoints, mergeStrategy);

    mergeLineHits(fileLineHits, entry.lineHits, mergeStrategy);
    fileBranchPoints = mergeBranchPoints(fileBranchPoints, entry.branchPoints, mergeStrategy);
  }

  let totalComplexity = 0;
  let hasAnyComplexity = false;

  const methods: DotNetMethodCoverage[] = [...byMethodKey.values()].map((acc) => {
    const lineSummary = summarizeLineHits(acc.lineHits);
    const branches = buildBranchHitsFromPoints(acc.branchPoints);
    const branchSummary = summarizeBranches(branches);

    if (acc.hasComplexity) {
      totalComplexity += acc.complexity;
      hasAnyComplexity = true;
    }

    return {
      name: acc.name,
      declaringType: acc.declaringType,
      shortTypeName: acc.shortTypeName,
      displayName: acc.displayName,
      fullName: acc.fullName,
      ...(acc.signature ? { signature: acc.signature } : {}),
      ...(acc.hasComplexity ? { complexity: acc.complexity } : {}),
      originalEntries: acc.originalEntries,
      isDemangled: acc.isDemangled,
      lineHits: lineSummary.sortedLineHits,
      coveredLines: lineSummary.coveredLines,
      uncoveredLines: lineSummary.uncoveredLines,
      totalLines: lineSummary.totalLines,
      lineRate: lineSummary.lineRate,
      lineCoveragePct: lineSummary.lineCoveragePct,
      branches,
      coveredBranches: branchSummary.coveredBranches,
      totalBranches: branchSummary.totalBranches,
      branchRate: branchSummary.branchRate,
      branchCoveragePct: branchSummary.branchCoveragePct,
    };
  });

  methods.sort((a, b) => a.fullName.localeCompare(b.fullName));

  return {
    methods,
    lineHits: summarizeLineHits(fileLineHits).sortedLineHits,
    branches: buildBranchHitsFromPoints(fileBranchPoints),
    ...(hasAnyComplexity ? { complexity: totalComplexity } : {}),
  };
}
