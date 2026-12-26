import type { PathRebaser } from "@ata/core";
import type { PathMapping } from "@ata/shared";

/**
 * Compiler-generated C# symbol classification detected during state-machine demangling.
 */
export type CompilerGeneratedKind =
  | "async-state-machine"
  | "iterator-state-machine"
  | "display-class"
  | "lambda"
  | "local-function"
  | "other";

/**
 * Strategy used when merging hit counts for lines or branches that share the same source location.
 */
export type HitMergeStrategy = "sum" | "max";

/**
 * Result of demangling a C# compiler-generated class/method name back to its declaring member.
 */
export interface DemangledTypeName {
  originalClassName: string;
  originalMethodName?: string;
  /** Full declaring type name including namespace (e.g., `DotNetApi.OrderProcessor`). */
  declaringType: string;
  /** Unqualified declaring type name (e.g., `OrderProcessor`). */
  shortTypeName: string;
  /** Normalized declaring method name (e.g., `ProcessAsync`). */
  methodName: string;
  /** Human-friendly display name (e.g., `OrderProcessor.ProcessAsync`). */
  displayName: string;
  /** Fully qualified member name (e.g., `DotNetApi.OrderProcessor.ProcessAsync`). */
  fullName: string;
  isCompilerGenerated: boolean;
  compilerGeneratedKind?: CompilerGeneratedKind;
}

/**
 * Raw branch arm / condition detail used internally for exact deduplication across
 * state-machine entries and multi-project reports.
 */
export interface DotNetBranchPoint {
  line: number;
  /** IL jump offset from Coverlet JSON (`Offset`) or Cobertura `<condition number="...">`. */
  offset?: number;
  endOffset?: number;
  /** Branch path index (0 or 1 in Coverlet JSON). Absent for Cobertura condition summaries. */
  path?: number;
  ordinal?: number;
  /** Hit count for a single branch path (Coverlet JSON). */
  hits: number;
  /** Number of covered arms represented by this point (used when merging Cobertura conditions). */
  coveredArms: number;
  /** Total arms represented by this point (1 for individual path, >=2 for condition summary). */
  totalArms: number;
  /** Explicit missing branch offsets/labels reported by Cobertura `missing-branches`. */
  missingBranches?: number[];
}

/**
 * Normalized branch coverage summary for a single source line in a `.NET` file.
 */
export interface DotNetBranchHit {
  id: string;
  line: number;
  coveredArms: number;
  totalArms: number;
  /** Per-arm hit counts (exact for Coverlet JSON; synthesized for Cobertura XML summaries). */
  hits: number[];
  /** Individual deduplicated branch points contributing to this line. */
  points: DotNetBranchPoint[];
  /** Coverage rate in `[0, 1]` truncated to 4 decimals to match Coverlet output. */
  rate: number;
  /** Coverage percentage in `[0, 100]` truncated to 2 decimals to match Coverlet output. */
  conditionCoveragePct: number;
  missingBranches?: number[];
  isPartial: boolean;
}

/**
 * Raw method coverage entry emitted by a parser before C# state-machine demangling/folding.
 */
export interface RawDotNetMethodEntry {
  className: string;
  methodName: string;
  signature?: string;
  complexity?: number;
  lineHits: Record<number, number>;
  branchPoints: DotNetBranchPoint[];
}

/**
 * Normalized, demangled method coverage record inside a `.NET` source file.
 */
export interface DotNetMethodCoverage {
  /** Normalized method name (e.g., `ProcessAsync`). */
  name: string;
  /** Full declaring type name including namespace (e.g., `DotNetApi.OrderProcessor`). */
  declaringType: string;
  /** Unqualified declaring type name (e.g., `OrderProcessor`). */
  shortTypeName: string;
  /** Display name (e.g., `OrderProcessor.ProcessAsync`). */
  displayName: string;
  /** Fully qualified member name (e.g., `DotNetApi.OrderProcessor.ProcessAsync`). */
  fullName: string;
  signature?: string;
  complexity?: number;
  /** Original raw `className::methodName` entries folded into this method. */
  originalEntries: string[];
  isDemangled: boolean;
  lineHits: Record<number, number>;
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineRate: number;
  lineCoveragePct: number;
  branches: DotNetBranchHit[];
  coveredBranches: number;
  totalBranches: number;
  branchRate: number;
  branchCoveragePct: number;
}

/**
 * Normalized coverage record for a single `.NET` source file.
 */
export interface DotNetFileCoverage {
  /** Workspace-relative POSIX path when rebased, otherwise normalized raw path. */
  path: string;
  sourceRebasedFrom?: string;
  isRebased: boolean;
  lineHits: Record<number, number>;
  coveredLines: number[];
  uncoveredLines: number[];
  totalLines: number;
  lineRate: number;
  lineCoveragePct: number;
  branches: DotNetBranchHit[];
  coveredBranches: number;
  totalBranches: number;
  branchRate: number;
  branchCoveragePct: number;
  methods: DotNetMethodCoverage[];
  complexity?: number;
}

/**
 * Normalized coverage report produced by the `.NET` Cobertura XML or Coverlet JSON parser,
 * or merged by the multi-project aggregator.
 */
export interface DotNetCoverageReport {
  format: "cobertura-xml" | "coverlet-json";
  ecosystem: "dotnet";
  reportPath?: string;
  generatedAt?: string;
  sources: string[];
  files: DotNetFileCoverage[];
  unmatchedFiles: string[];
  totalLines: number;
  coveredLines: number;
  lineRate: number;
  lineCoveragePct: number;
  totalBranches: number;
  coveredBranches: number;
  branchRate: number;
  branchCoveragePct: number;
}

/**
 * Options accepted by `.NET` coverage parsers.
 */
export interface DotNetParseOptions {
  /** Known workspace-relative file paths used to rebase foreign/CI/container report paths. */
  workspaceFiles?: Iterable<string>;
  /** Reusable {@link PathRebaser} instance (takes precedence over `workspaceFiles`). */
  pathRebaser?: PathRebaser;
  /** Explicit prefix mappings passed to a newly created {@link PathRebaser}. */
  explicitMappings?: readonly PathMapping[];
  /** Optional report file path recorded on the returned report metadata. */
  reportPath?: string;
  /** Hit merge strategy when folding shared lines/branches (default: `"sum"`). */
  mergeStrategy?: HitMergeStrategy;
}
