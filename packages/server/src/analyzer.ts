import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  type DotNetCoverageReport,
  parseAndAggregateDotNetReports,
  type RawDotNetReportInput,
  toBranchSpans,
} from "@ata/adapter-dotnet";
import {
  calculateCoveragePct,
  type ParsedCoverageReport,
  parseIstanbulJson,
  parseLcov,
  parseCoberturaXml as parseNodeCoberturaXml,
  resolveCoverageReports,
} from "@ata/adapter-node-ts";
import {
  checkWorkspaceStaleness,
  createPathRebaser,
  type DiscoveredReport,
  detectWorkspace,
  getGitChurn,
  getGitDiffLines,
  isTestFile,
  linkTestFiles,
} from "@ata/core";
import {
  type CoverageReportInfo,
  type Ecosystem,
  type FileAnalysisRecord,
  type PathMapping,
  type WorkspaceAnalysis,
  WorkspaceAnalysisSchema,
  type WorkspaceSummary,
} from "@ata/shared";

export class WorkspaceNotFoundError extends Error {
  constructor(workspacePath: string) {
    super(`Workspace path does not exist: ${workspacePath}`);
    this.name = "WorkspaceNotFoundError";
  }
}

export class InvalidWorkspaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidWorkspaceError";
  }
}

export interface AnalyzeWorkspaceOptions {
  /** Explicit coverage report paths/globs (e.g. `["golden-reports/*"]`). */
  reportPaths?: readonly string[];
  /** Explicit CI/container-to-local prefix mappings for path rebasing. */
  pathMappings?: readonly PathMapping[];
  /** Optional Git base ref for merge-base diff detection. */
  baseBranch?: string;
  /** When true, return only files present in the current Git diff. */
  diffOnly?: boolean;
  /** Extra POSIX glob patterns to exclude from analysis. */
  extraExcludePatterns?: readonly string[];
}

function readGitBranchInfo(
  workspaceRoot: string,
): Promise<{ isGitRepo: boolean; branch?: string }> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      {
        cwd: workspaceRoot,
        shell: false,
        timeout: 5_000,
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
      (error, stdout) => {
        if (error) {
          resolve({ isGitRepo: false });
          return;
        }
        const branch = stdout.trim();
        resolve({
          isGitRepo: true,
          branch: branch.length > 0 && branch !== "HEAD" ? branch : undefined,
        });
      },
    );
  });
}

function toStringKeyedLineHits(lineHits: Readonly<Record<number, number>>): Record<string, number> {
  const result: Record<string, number> = {};
  const lines = Object.keys(lineHits)
    .map((key) => Number.parseInt(key, 10))
    .filter((line) => Number.isFinite(line) && line > 0)
    .sort((a, b) => a - b);
  for (const line of lines) {
    result[String(line)] = lineHits[line] ?? 0;
  }
  return result;
}

function mapDotNetReportPathsByFile(
  rawInputs: readonly RawDotNetReportInput[],
  dotNetReport: DotNetCoverageReport,
): Map<string, string> {
  const byFile = new Map<string, string>();
  if (rawInputs.length === 0) {
    return byFile;
  }

  // Prefer coverlet-json reports when multiple reports cover the same file.
  const sortedInputs = [...rawInputs].sort((a, b) => {
    const aScore = a.format === "coverlet-json" ? 0 : 1;
    const bScore = b.format === "coverlet-json" ? 0 : 1;
    return aScore - bScore;
  });

  const fallbackPath = sortedInputs[0]?.reportPath;
  for (const file of dotNetReport.files) {
    if (sortedInputs.length === 1 && fallbackPath) {
      byFile.set(file.path, fallbackPath);
      continue;
    }

    const baseName = path.posix.basename(file.path);
    const matched = sortedInputs.find((input) => input.content.includes(baseName));
    const chosen = matched?.reportPath ?? fallbackPath;
    if (chosen) {
      byFile.set(file.path, chosen);
    }
  }

  return byFile;
}

function parseNodeTsReport(
  report: DiscoveredReport,
  pathRebaser: ReturnType<typeof createPathRebaser>,
): ParsedCoverageReport {
  const content = readFileSync(report.path, "utf8");
  const options = {
    pathRebaser,
    reportPath: report.path,
  };

  switch (report.format) {
    case "istanbul-json":
      return parseIstanbulJson(content, options);
    case "lcov":
      return parseLcov(content, options);
    case "cobertura-xml":
      return parseNodeCoberturaXml(content, options);
    default:
      throw new Error(`Unsupported Node/TS report format: ${report.format}`);
  }
}

export function computeWorkspaceSummary(
  files: readonly FileAnalysisRecord[],
  excludedFilesCount: number,
  ecosystems: readonly Ecosystem[],
): WorkspaceSummary {
  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;
  let staleFileCount = 0;
  let diffFileCount = 0;
  let highRiskSymbolCount = 0;
  let untestedErrorPathCount = 0;
  let zeroCoverageExportCount = 0;
  let survivingMutantCount = 0;
  let totalAdvisories = 0;
  const ecosystemSet = new Set<Ecosystem>(ecosystems);

  for (const file of files) {
    ecosystemSet.add(file.ecosystem);
    totalLines += file.totalLines;
    coveredLines += file.coveredLines.length;
    totalBranches += file.totalBranches;
    coveredBranches += file.coveredBranches;
    if (file.isCoverageStale) {
      staleFileCount += 1;
    }
    if (file.inCurrentDiff) {
      diffFileCount += 1;
    }
    survivingMutantCount += file.survivingMutants.length;
    totalAdvisories += file.advisories.length;

    for (const symbol of file.symbols) {
      if (symbol.riskScore >= 10) {
        highRiskSymbolCount += 1;
      }
    }

    for (const advisory of file.advisories) {
      if (advisory.category === "untested-error-path") {
        untestedErrorPathCount += 1;
      } else if (advisory.category === "zero-coverage-export") {
        zeroCoverageExportCount += 1;
      }
    }
  }

  return {
    totalFiles: files.length,
    excludedFiles: excludedFilesCount,
    staleFileCount,
    diffFileCount,
    totalLines,
    coveredLines,
    lineCoveragePct: calculateCoveragePct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchCoveragePct: calculateCoveragePct(coveredBranches, totalBranches),
    highRiskSymbolCount,
    untestedErrorPathCount,
    zeroCoverageExportCount,
    survivingMutantCount,
    totalAdvisories,
    ecosystems: [...ecosystemSet].sort(),
  };
}

/**
 * Returns a copy of a {@link WorkspaceAnalysis} filtered strictly to files present in
 * the current Git diff, with summary metrics recomputed.
 */
export function filterWorkspaceAnalysisByDiff(analysis: WorkspaceAnalysis): WorkspaceAnalysis {
  const diffFiles = analysis.files.filter((file) => file.inCurrentDiff);
  return {
    ...analysis,
    files: diffFiles,
    summary: computeWorkspaceSummary(
      diffFiles,
      analysis.summary.excludedFiles,
      analysis.ecosystems,
    ),
  };
}

/**
 * Phase 1 workspace analysis pipeline combining `@ata/core`, `@ata/adapter-node-ts`,
 * and `@ata/adapter-dotnet` into a schema-validated {@link WorkspaceAnalysis} payload.
 */
export async function analyzeWorkspace(
  workspacePathInput: string,
  options: AnalyzeWorkspaceOptions = {},
): Promise<WorkspaceAnalysis> {
  const workspacePath = path.resolve(workspacePathInput);

  let stats: import("node:fs").Stats;
  try {
    stats = statSync(workspacePath);
  } catch {
    throw new WorkspaceNotFoundError(workspacePath);
  }
  if (!stats.isDirectory()) {
    throw new InvalidWorkspaceError(`Workspace path is not a directory: ${workspacePath}`);
  }

  const detection = detectWorkspace(workspacePath, {
    reportPaths: options.reportPaths,
    extraExcludePatterns: options.extraExcludePatterns,
  });

  const warnings = [...detection.warnings];
  const sourceFileSet = new Set(detection.sourceFiles);
  const excludedSet = new Set(detection.excludedFiles.map((entry) => entry.path));
  // Include excluded files in the rebaser so foreign/raw noise paths normalize to canonical
  // workspace-relative paths and get filtered cleanly by excludedSet/sourceFileSet.
  const allRebasableFiles = [
    ...detection.sourceFiles,
    ...detection.excludedFiles.map((entry) => entry.path),
  ];
  const pathRebaser = createPathRebaser(allRebasableFiles, options.pathMappings);

  // Run Git metadata services in parallel; each degrades gracefully outside a Git repo.
  const [gitInfo, churnMap, diffLinesMap] = await Promise.all([
    readGitBranchInfo(workspacePath),
    getGitChurn(workspacePath),
    getGitDiffLines(workspacePath, { baseRef: options.baseBranch }),
  ]);

  const productionFiles = detection.sourceFiles.filter((file) => !isTestFile(file));
  const testFiles = detection.sourceFiles.filter((file) => isTestFile(file));
  const linkedTestsMap = linkTestFiles(workspacePath, productionFiles, testFiles);

  // Partition discovered reports by ecosystem.
  const nodeTsReports: DiscoveredReport[] = [];
  const dotNetReports: DiscoveredReport[] = [];
  for (const report of detection.reports) {
    if (report.ecosystem === "node-ts") {
      nodeTsReports.push(report);
    } else {
      dotNetReports.push(report);
    }
  }

  const reportInfos: CoverageReportInfo[] = [];
  const fileRecords: FileAnalysisRecord[] = [];
  const seenFilePaths = new Set<string>();

  // --- Node / TypeScript ingestion ---
  if (nodeTsReports.length > 0) {
    const parsedNodeReports: ParsedCoverageReport[] = [];
    for (const report of nodeTsReports) {
      try {
        parsedNodeReports.push(parseNodeTsReport(report, pathRebaser));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Failed to parse Node/TS report ${report.relativePath}: ${message}`);
      }
    }

    if (parsedNodeReports.length > 0) {
      const resolvedNode = resolveCoverageReports(parsedNodeReports);
      for (const info of resolvedNode.reports) {
        const matchedDiscovered = nodeTsReports.find((r) => r.path === info.path);
        reportInfos.push({
          ...info,
          generatedAt: matchedDiscovered
            ? new Date(matchedDiscovered.mtimeMs).toISOString()
            : info.generatedAt,
        });
      }

      for (const file of resolvedNode.files) {
        if (
          !sourceFileSet.has(file.path) ||
          excludedSet.has(file.path) ||
          seenFilePaths.has(file.path)
        ) {
          continue;
        }
        seenFilePaths.add(file.path);

        const diffLines = diffLinesMap.get(file.path) ?? [];
        const record: FileAnalysisRecord = {
          path: file.path,
          ecosystem: "node-ts",
          ...(file.sourceRebasedFrom ? { sourceRebasedFrom: file.sourceRebasedFrom } : {}),
          commits90d: churnMap.get(file.path) ?? 0,
          inCurrentDiff: diffLines.length > 0,
          changedLinesInDiff: diffLines,
          isCoverageStale: false,
          ...(file.coverageReportPath ? { coverageReportPath: file.coverageReportPath } : {}),
          coveredLines: file.coveredLines,
          uncoveredLines: file.uncoveredLines,
          lineHits: file.lineHits,
          totalLines: file.totalLines,
          lineCoveragePct: file.lineCoveragePct,
          totalBranches: file.totalBranches,
          coveredBranches: file.coveredBranches,
          branchCoveragePct: file.branchCoveragePct,
          branches: file.branches,
          symbols: [],
          linkedTestFiles: linkedTestsMap.get(file.path) ?? [],
          survivingMutants: [],
          advisories: [],
          riskScore: 0,
          excluded: false,
        };
        fileRecords.push(record);
      }
    }
  }

  // --- .NET (C#) ingestion ---
  if (dotNetReports.length > 0) {
    const rawDotNetInputs: RawDotNetReportInput[] = [];
    for (const report of dotNetReports) {
      if (report.format !== "cobertura-xml" && report.format !== "coverlet-json") {
        continue;
      }
      try {
        rawDotNetInputs.push({
          content: readFileSync(report.path, "utf8"),
          format: report.format,
          reportPath: report.path,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Failed to read .NET report ${report.relativePath}: ${message}`);
      }
    }

    if (rawDotNetInputs.length > 0) {
      try {
        const aggregatedDotNet = parseAndAggregateDotNetReports(rawDotNetInputs, { pathRebaser });
        const dotNetFileReportMap = mapDotNetReportPathsByFile(rawDotNetInputs, aggregatedDotNet);

        for (const report of dotNetReports) {
          if (report.format !== "cobertura-xml" && report.format !== "coverlet-json") {
            continue;
          }
          reportInfos.push({
            format: report.format,
            ecosystem: "dotnet",
            path: report.path,
            generatedAt: aggregatedDotNet.generatedAt ?? new Date(report.mtimeMs).toISOString(),
            isStale: false,
            fileCount: aggregatedDotNet.files.filter(
              (f) => sourceFileSet.has(f.path) && !excludedSet.has(f.path),
            ).length,
          });
        }

        for (const file of aggregatedDotNet.files) {
          if (
            !sourceFileSet.has(file.path) ||
            excludedSet.has(file.path) ||
            seenFilePaths.has(file.path)
          ) {
            continue;
          }
          seenFilePaths.add(file.path);

          const diffLines = diffLinesMap.get(file.path) ?? [];
          const reportPath = dotNetFileReportMap.get(file.path);
          const record: FileAnalysisRecord = {
            path: file.path,
            ecosystem: "dotnet",
            ...(file.sourceRebasedFrom ? { sourceRebasedFrom: file.sourceRebasedFrom } : {}),
            commits90d: churnMap.get(file.path) ?? 0,
            inCurrentDiff: diffLines.length > 0,
            changedLinesInDiff: diffLines,
            isCoverageStale: false,
            ...(reportPath ? { coverageReportPath: reportPath } : {}),
            coveredLines: file.coveredLines,
            uncoveredLines: file.uncoveredLines,
            lineHits: toStringKeyedLineHits(file.lineHits),
            totalLines: file.totalLines,
            lineCoveragePct: file.lineCoveragePct,
            totalBranches: file.totalBranches,
            coveredBranches: file.coveredBranches,
            branchCoveragePct: file.branchCoveragePct,
            branches: toBranchSpans(file.branches),
            symbols: [],
            linkedTestFiles: linkedTestsMap.get(file.path) ?? [],
            survivingMutants: [],
            advisories: [],
            riskScore: 0,
            excluded: false,
          };
          fileRecords.push(record);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Failed to parse .NET coverage reports: ${message}`);
      }
    }
  }

  // Sort deterministically by file path in Phase 1 (Risk Score sorting takes over in M2/T13).
  fileRecords.sort((a, b) => a.path.localeCompare(b.path));

  // Check coverage staleness against source mtimes.
  const stalenessResult = checkWorkspaceStaleness(
    fileRecords.map((record) => ({
      filePath: path.join(workspacePath, record.path),
      reportPath: record.coverageReportPath ?? null,
    })),
  );

  const staleReportPaths = new Set<string>();
  for (let i = 0; i < fileRecords.length; i += 1) {
    const record = fileRecords[i];
    const staleness = stalenessResult.results[i];
    if (!record || !staleness) {
      continue;
    }
    record.isCoverageStale = staleness.isCoverageStale;
    if (staleness.sourceMtimeMs !== null) {
      record.sourceMtimeMs = staleness.sourceMtimeMs;
    }
    if (staleness.reportMtimeMs !== null) {
      record.reportMtimeMs = staleness.reportMtimeMs;
    }
    if (staleness.isCoverageStale && record.coverageReportPath) {
      staleReportPaths.add(record.coverageReportPath);
    }
  }

  for (const info of reportInfos) {
    if (staleReportPaths.has(info.path)) {
      info.isStale = true;
    }
  }

  const ecosystems = [...new Set<Ecosystem>([...detection.ecosystems])].sort();
  const analysis: WorkspaceAnalysis = {
    schemaVersion: "1.0.0",
    workspacePath,
    workspaceName: path.basename(workspacePath) || workspacePath,
    analyzedAt: new Date().toISOString(),
    isGitRepo: gitInfo.isGitRepo,
    ...(gitInfo.branch ? { gitBranch: gitInfo.branch } : {}),
    ecosystems,
    reports: reportInfos,
    summary: computeWorkspaceSummary(fileRecords, detection.excludedFiles.length, ecosystems),
    files: fileRecords,
    warnings,
  };

  const validated = WorkspaceAnalysisSchema.parse(analysis);
  return options.diffOnly ? filterWorkspaceAnalysisByDiff(validated) : validated;
}
