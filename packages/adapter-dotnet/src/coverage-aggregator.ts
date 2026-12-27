import type { PathRebaser } from "@ata/core";
import { parseCoberturaXml } from "./cobertura-parser.js";
import {
  buildBranchHitsFromPoints,
  computeTruncatedPct,
  computeTruncatedRate,
  mergeBranchPoints,
  mergeLineHits,
  summarizeBranches,
  summarizeLineHits,
} from "./coverage-math.js";
import { parseCoverletJson } from "./coverlet-json-parser.js";
import type {
  DotNetBranchPoint,
  DotNetCoverageReport,
  DotNetFileCoverage,
  DotNetMethodCoverage,
  DotNetParseOptions,
  HitMergeStrategy,
} from "./types.js";

/**
 * Options for multi-project `.sln` coverage aggregation.
 */
export interface AggregateDotNetOptions {
  /**
   * Strategy for combining hit counts across overlapping files/lines/branch arms.
   * Defaults to `"max"` so shared project files are deduplicated without artificially
   * inflating counts; lines covered in *any* project remain covered under both `"max"` and `"sum"`.
   */
  mergeStrategy?: HitMergeStrategy;
  /** Optional synthetic report path label for the aggregated report. */
  reportPath?: string;
}

/**
 * Raw report input accepted by {@link parseAndAggregateDotNetReports}.
 */
export interface RawDotNetReportInput {
  content: string;
  format?: "cobertura-xml" | "coverlet-json";
  reportPath?: string;
  pathRebaser?: PathRebaser;
}

interface MethodBucket {
  declaringType: string;
  shortTypeName: string;
  name: string;
  displayName: string;
  fullName: string;
  signature?: string;
  complexity?: number;
  originalEntries: Set<string>;
  isDemangled: boolean;
  lineHits: Record<number, number>;
  branchPoints: DotNetBranchPoint[];
}

interface FileBucket {
  path: string;
  sourceRebasedFrom?: string;
  isRebased: boolean;
  lineHits: Record<number, number>;
  branchPoints: DotNetBranchPoint[];
  methods: Map<string, MethodBucket>;
  complexity?: number;
}

function finalizeMethod(bucket: MethodBucket): DotNetMethodCoverage {
  const lineSummary = summarizeLineHits(bucket.lineHits);
  const branches = buildBranchHitsFromPoints(bucket.branchPoints);
  const branchSummary = summarizeBranches(branches);

  return {
    name: bucket.name,
    declaringType: bucket.declaringType,
    shortTypeName: bucket.shortTypeName,
    displayName: bucket.displayName,
    fullName: bucket.fullName,
    ...(bucket.signature ? { signature: bucket.signature } : {}),
    ...(bucket.complexity !== undefined ? { complexity: bucket.complexity } : {}),
    originalEntries: [...bucket.originalEntries],
    isDemangled: bucket.isDemangled,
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
}

/**
 * Merges multiple `.NET` coverage reports (for example, `TestResults/<project>/coverage.{cobertura.xml,json}`
 * emitted across multiple test projects in a `.sln`) into a single deduplicated report.
 *
 * Overlapping files, methods, lines, and branch points are deduplicated so totals are never
 * double-counted. When a `coverlet-json` report and a `cobertura-xml` report cover the same
 * `(line, offset)` branch point, the exact Coverlet per-path hit counts are preserved.
 */
export function aggregateDotNetReports(
  reports: readonly DotNetCoverageReport[],
  options: AggregateDotNetOptions = {},
): DotNetCoverageReport {
  const mergeStrategy = options.mergeStrategy ?? "max";
  const fileBuckets = new Map<string, FileBucket>();
  const sourceSet = new Set<string>();
  const unmatchedSet = new Set<string>();
  let latestTimestamp: string | undefined;
  let format: "cobertura-xml" | "coverlet-json" = "cobertura-xml";

  // Sort so coverlet-json reports are merged cleanly alongside cobertura-xml and preserve
  // exact per-path branch hits when both formats describe the same file.
  const orderedReports = [...reports].sort((a, b) => {
    if (a.format === b.format) {
      return 0;
    }
    return a.format === "coverlet-json" ? -1 : 1;
  });

  if (orderedReports[0]) {
    format = orderedReports[0].format;
  }

  for (const report of orderedReports) {
    for (const source of report.sources) {
      sourceSet.add(source);
    }
    for (const unmatched of report.unmatchedFiles) {
      unmatchedSet.add(unmatched);
    }
    if (report.generatedAt) {
      if (!latestTimestamp || report.generatedAt > latestTimestamp) {
        latestTimestamp = report.generatedAt;
      }
    }

    for (const file of report.files) {
      let bucket = fileBuckets.get(file.path);
      if (!bucket) {
        bucket = {
          path: file.path,
          ...(file.sourceRebasedFrom !== undefined
            ? { sourceRebasedFrom: file.sourceRebasedFrom }
            : {}),
          isRebased: file.isRebased,
          lineHits: {},
          branchPoints: [],
          methods: new Map(),
          ...(file.complexity !== undefined ? { complexity: file.complexity } : {}),
        };
        fileBuckets.set(file.path, bucket);
      } else {
        if (!bucket.isRebased && file.isRebased) {
          bucket.isRebased = true;
          bucket.sourceRebasedFrom = file.sourceRebasedFrom;
        }
        if (file.complexity !== undefined) {
          bucket.complexity = Math.max(bucket.complexity ?? 0, file.complexity);
        }
      }

      mergeLineHits(bucket.lineHits, file.lineHits, mergeStrategy);
      const fileBranchPoints = file.branches.flatMap((branch) => branch.points);
      bucket.branchPoints = mergeBranchPoints(bucket.branchPoints, fileBranchPoints, mergeStrategy);

      for (const method of file.methods) {
        const methodKey = `${method.declaringType}::${method.name}`;
        let methodBucket = bucket.methods.get(methodKey);
        if (!methodBucket) {
          methodBucket = {
            declaringType: method.declaringType,
            shortTypeName: method.shortTypeName,
            name: method.name,
            displayName: method.displayName,
            fullName: method.fullName,
            ...(method.signature ? { signature: method.signature } : {}),
            ...(method.complexity !== undefined ? { complexity: method.complexity } : {}),
            originalEntries: new Set(method.originalEntries),
            isDemangled: method.isDemangled,
            lineHits: {},
            branchPoints: [],
          };
          bucket.methods.set(methodKey, methodBucket);
        } else {
          if (!methodBucket.signature && method.signature) {
            methodBucket.signature = method.signature;
          }
          if (method.complexity !== undefined) {
            methodBucket.complexity = Math.max(methodBucket.complexity ?? 0, method.complexity);
          }
          if (method.isDemangled) {
            methodBucket.isDemangled = true;
          }
          for (const original of method.originalEntries) {
            methodBucket.originalEntries.add(original);
          }
        }

        mergeLineHits(methodBucket.lineHits, method.lineHits, mergeStrategy);
        const methodBranchPoints = method.branches.flatMap((branch) => branch.points);
        methodBucket.branchPoints = mergeBranchPoints(
          methodBucket.branchPoints,
          methodBranchPoints,
          mergeStrategy,
        );
      }
    }
  }

  const files: DotNetFileCoverage[] = [];
  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;

  for (const bucket of fileBuckets.values()) {
    const lineSummary = summarizeLineHits(bucket.lineHits);
    const branches = buildBranchHitsFromPoints(bucket.branchPoints);
    const branchSummary = summarizeBranches(branches);
    const methods = [...bucket.methods.values()]
      .map(finalizeMethod)
      .sort((a, b) => a.fullName.localeCompare(b.fullName));

    totalLines += lineSummary.totalLines;
    coveredLines += lineSummary.coveredLines.length;
    totalBranches += branchSummary.totalBranches;
    coveredBranches += branchSummary.coveredBranches;

    files.push({
      path: bucket.path,
      ...(bucket.sourceRebasedFrom !== undefined
        ? { sourceRebasedFrom: bucket.sourceRebasedFrom }
        : {}),
      isRebased: bucket.isRebased,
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
      methods,
      ...(bucket.complexity !== undefined ? { complexity: bucket.complexity } : {}),
    });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format,
    ecosystem: "dotnet",
    ...(options.reportPath ? { reportPath: options.reportPath } : {}),
    ...(latestTimestamp ? { generatedAt: latestTimestamp } : {}),
    sources: [...sourceSet],
    files,
    unmatchedFiles: [...unmatchedSet].sort(),
    totalLines,
    coveredLines,
    lineRate: computeTruncatedRate(coveredLines, totalLines),
    lineCoveragePct: computeTruncatedPct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchRate: computeTruncatedRate(coveredBranches, totalBranches),
    branchCoveragePct: computeTruncatedPct(coveredBranches, totalBranches),
  };
}

function inferDotNetReportFormat(input: RawDotNetReportInput): "cobertura-xml" | "coverlet-json" {
  if (input.format) {
    return input.format;
  }
  const pathLower = (input.reportPath ?? "").toLowerCase();
  if (pathLower.endsWith(".xml")) {
    return "cobertura-xml";
  }
  if (pathLower.endsWith(".json")) {
    return "coverlet-json";
  }
  return input.content.trimStart().startsWith("<") ? "cobertura-xml" : "coverlet-json";
}

/**
 * Convenience helper that parses multiple raw Cobertura XML / Coverlet JSON report strings
 * and merges them with {@link aggregateDotNetReports}.
 */
export function parseAndAggregateDotNetReports(
  inputs: readonly RawDotNetReportInput[],
  parseOptions: DotNetParseOptions = {},
  aggregateOptions: AggregateDotNetOptions = {},
): DotNetCoverageReport {
  const reports = inputs.map((input) => {
    const format = inferDotNetReportFormat(input);
    const options: DotNetParseOptions = {
      ...parseOptions,
      ...(input.pathRebaser ? { pathRebaser: input.pathRebaser } : {}),
      ...(input.reportPath ? { reportPath: input.reportPath } : {}),
    };
    return format === "cobertura-xml"
      ? parseCoberturaXml(input.content, options)
      : parseCoverletJson(input.content, options);
  });

  return aggregateDotNetReports(reports, aggregateOptions);
}
