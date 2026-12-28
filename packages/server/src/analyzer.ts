import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  aggregateDartLcovReports,
  analyzeDartFiles,
  type DartSourceInput,
  detectDartFlutterSdkOnPath,
  type ParsedDartCoverageReport,
  type ParsedDartFileCoverage,
  parseDartLcov,
  type ReconciledDartFile,
} from "@ata/adapter-dart";
import {
  type DotNetCoverageReport,
  parseAndAggregateDotNetReports,
  type RawDotNetReportInput,
  type ReconciledDotNetFile,
  type RoslynBridgeOptions,
  reconcileDotNetFiles,
  toBranchSpans,
  tryAnalyzeCSharpFiles,
} from "@ata/adapter-dotnet";
import {
  analyzeTypeScriptFiles,
  calculateCoveragePct,
  type ParsedCoverageReport,
  type ParsedFileCoverage,
  parseIstanbulJson,
  parseLcov,
  parseCoberturaXml as parseNodeCoberturaXml,
  type ReconciledFileCoverage,
  type ResolvedFileCoverage,
  resolveCoverageReports,
  type TypeScriptSourceInput,
} from "@ata/adapter-node-ts";
import {
  type AdvisoryEngineInput,
  checkWorkspaceStaleness,
  createPathRebaser,
  type DiscoveredReport,
  detectTestingSetupGaps,
  detectWorkspace,
  getGitChurn,
  getGitDiffLines,
  inferReportBaseDir,
  isTestFile,
  linkTestFiles,
  rankAndAdviseFiles,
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
  /** Optional Roslyn C# AST bridge configuration (e.g., custom DLL path or injectable runner). */
  roslynOptions?: RoslynBridgeOptions;
  /** Optional PATH override for Flutter/Dart SDK probing (used in deterministic tests). */
  dartSdkPathEnv?: string;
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

function toNumericLineHits(lineHits: Readonly<Record<string, number>>): Record<number, number> {
  const result: Record<number, number> = {};
  for (const [key, value] of Object.entries(lineHits)) {
    const line = Number.parseInt(key, 10);
    if (Number.isFinite(line) && line > 0) {
      result[line] = value;
    }
  }
  return result;
}

function toParsedFileCoverage(resolved: ResolvedFileCoverage): ParsedFileCoverage {
  return {
    path: resolved.path,
    rawPath: resolved.sourceRebasedFrom ?? resolved.path,
    wasRebased: resolved.sourceRebasedFrom !== undefined,
    format: resolved.sourceFormat,
    lineHits: toNumericLineHits(resolved.lineHits),
    coveredLines: resolved.coveredLines,
    uncoveredLines: resolved.uncoveredLines,
    totalLines: resolved.totalLines,
    coveredLineCount: resolved.coveredLines.length,
    lineCoveragePct: resolved.lineCoveragePct,
    branches: resolved.parsedBranches,
    totalBranches: resolved.totalBranches,
    coveredBranches: resolved.coveredBranches,
    branchCoveragePct: resolved.branchCoveragePct,
    functions: resolved.functions,
    totalFunctions: resolved.totalFunctions,
    coveredFunctions: resolved.coveredFunctions,
    functionCoveragePct: resolved.functionCoveragePct,
    ...(resolved.statements !== undefined ? { statements: resolved.statements } : {}),
  };
}

function toWorkspaceRelativePosix(workspacePath: string, filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  if (!path.isAbsolute(filePath)) {
    return normalized.replace(/^(?:\.\/)+/, "");
  }
  return path.relative(workspacePath, filePath).replace(/\\/g, "/");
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
  const baseDir = inferReportBaseDir(report.relativePath);
  const options = {
    pathRebaser: baseDir ? pathRebaser.withBaseDir(baseDir) : pathRebaser,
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
 * Full workspace analysis pipeline combining `@ata/core`, `@ata/adapter-node-ts` (TS AST +
 * coverage reconciliation), `@ata/adapter-dotnet` (batch Roslyn AST + demangled coverage
 * reconciliation), and `rankAndAdviseFiles` into a schema-validated {@link WorkspaceAnalysis}.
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
  const dartReports: DiscoveredReport[] = [];
  for (const report of detection.reports) {
    if (report.ecosystem === "node-ts") {
      nodeTsReports.push(report);
    } else if (report.ecosystem === "flutter-dart") {
      dartReports.push(report);
    } else {
      dotNetReports.push(report);
    }
  }

  const reportInfos: CoverageReportInfo[] = [];
  const advisoryInputs: AdvisoryEngineInput[] = [];
  const seenFilePaths = new Set<string>();

  // --- Node / TypeScript ingestion + AST reconciliation ---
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

      const nodeCandidates: ResolvedFileCoverage[] = [];
      for (const file of resolvedNode.files) {
        if (
          !sourceFileSet.has(file.path) ||
          excludedSet.has(file.path) ||
          seenFilePaths.has(file.path)
        ) {
          continue;
        }
        seenFilePaths.add(file.path);
        nodeCandidates.push(file);
      }

      const tsSourceInputs: TypeScriptSourceInput[] = [];
      const tsCoverageByPath = new Map<string, ParsedFileCoverage>();
      for (const file of nodeCandidates) {
        tsCoverageByPath.set(file.path, toParsedFileCoverage(file));
        try {
          const sourceText = readFileSync(path.join(workspacePath, file.path), "utf8");
          tsSourceInputs.push({ filePath: file.path, sourceText });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(
            `Failed to read TypeScript source ${file.path} for AST analysis; using coverage-only record: ${message}`,
          );
        }
      }

      const reconciledNodeByPath = new Map<string, ReconciledFileCoverage>();
      if (tsSourceInputs.length > 0) {
        try {
          const reconciledList = analyzeTypeScriptFiles(tsSourceInputs, tsCoverageByPath);
          for (const reconciled of reconciledList) {
            reconciledNodeByPath.set(reconciled.filePath, reconciled);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(
            `TypeScript AST analysis failed; falling back to coverage-only records: ${message}`,
          );
        }
      }

      for (const file of nodeCandidates) {
        const reconciled = reconciledNodeByPath.get(file.path);
        const input: AdvisoryEngineInput = {
          relativePath: file.path,
          ecosystem: "node-ts",
          ...(file.sourceRebasedFrom ? { sourceRebasedFrom: file.sourceRebasedFrom } : {}),
          gitChurn90d: churnMap.get(file.path) ?? 0,
          changedLinesInDiff: diffLinesMap.get(file.path) ?? [],
          isCoverageStale: false,
          ...(file.coverageReportPath ? { coverageReportPath: file.coverageReportPath } : {}),
          executedLines: file.coveredLines,
          uncoveredLines: file.uncoveredLines,
          lineHits: file.lineHits,
          totalLines: file.totalLines,
          lineCoveragePct: file.lineCoveragePct,
          totalBranches: file.totalBranches,
          coveredBranches: file.coveredBranches,
          branchCoveragePct: file.branchCoveragePct,
          branches: reconciled ? reconciled.branches : file.branches,
          ...(reconciled ? { partialBranches: reconciled.partialBranches } : {}),
          ...(reconciled ? { uncoveredErrorPaths: reconciled.uncoveredErrorPaths } : {}),
          symbols: reconciled ? reconciled.symbols : [],
          linkedTestFiles: linkedTestsMap.get(file.path) ?? [],
          excluded: false,
        };
        advisoryInputs.push(input);
      }
    }
  }

  // --- .NET (C#) ingestion + batch Roslyn AST reconciliation ---
  if (dotNetReports.length > 0) {
    const rawDotNetInputs: RawDotNetReportInput[] = [];
    for (const report of dotNetReports) {
      if (report.format !== "cobertura-xml" && report.format !== "coverlet-json") {
        continue;
      }
      try {
        const baseDir = inferReportBaseDir(report.relativePath);
        rawDotNetInputs.push({
          content: readFileSync(report.path, "utf8"),
          format: report.format,
          reportPath: report.path,
          ...(baseDir ? { pathRebaser: pathRebaser.withBaseDir(baseDir) } : {}),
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

        const dotNetCandidates = aggregatedDotNet.files.filter((file) => {
          if (
            !sourceFileSet.has(file.path) ||
            excludedSet.has(file.path) ||
            seenFilePaths.has(file.path)
          ) {
            return false;
          }
          seenFilePaths.add(file.path);
          return true;
        });

        const reconciledDotNetByPath = new Map<string, ReconciledDotNetFile>();
        if (dotNetCandidates.length > 0) {
          const absPaths = dotNetCandidates.map((file) => path.join(workspacePath, file.path));
          try {
            const roslynResult = await tryAnalyzeCSharpFiles(absPaths, options.roslynOptions);
            if (!roslynResult.available) {
              warnings.push(
                `Roslyn C# AST analysis unavailable (${roslynResult.reason}); falling back to coverage-only records for .NET files.`,
              );
            } else {
              for (const astError of roslynResult.response.errors) {
                warnings.push(
                  `Roslyn AST error for ${toWorkspaceRelativePosix(workspacePath, astError.file)}: ${astError.message}`,
                );
              }
              const reconciledList = reconcileDotNetFiles(
                roslynResult.response.files,
                aggregatedDotNet,
              );
              for (const reconciled of reconciledList) {
                reconciledDotNetByPath.set(
                  toWorkspaceRelativePosix(workspacePath, reconciled.path),
                  reconciled,
                );
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            warnings.push(
              `Roslyn C# AST analysis failed (${message}); falling back to coverage-only records for .NET files.`,
            );
          }
        }

        for (const file of dotNetCandidates) {
          const reconciled = reconciledDotNetByPath.get(file.path);
          const reportPath = dotNetFileReportMap.get(file.path);
          const input: AdvisoryEngineInput = {
            relativePath: file.path,
            ecosystem: "dotnet",
            ...(file.sourceRebasedFrom ? { sourceRebasedFrom: file.sourceRebasedFrom } : {}),
            gitChurn90d: churnMap.get(file.path) ?? 0,
            changedLinesInDiff: diffLinesMap.get(file.path) ?? [],
            isCoverageStale: false,
            ...(reportPath ? { coverageReportPath: reportPath } : {}),
            executedLines: file.coveredLines,
            uncoveredLines: file.uncoveredLines,
            lineHits: toStringKeyedLineHits(file.lineHits),
            totalLines: file.totalLines,
            lineCoveragePct: file.lineCoveragePct,
            totalBranches: file.totalBranches,
            coveredBranches: file.coveredBranches,
            branchCoveragePct: file.branchCoveragePct,
            branches: reconciled ? reconciled.branches : toBranchSpans(file.branches),
            ...(reconciled ? { partialBranches: reconciled.partialBranches } : {}),
            ...(reconciled ? { uncoveredErrorPaths: reconciled.uncoveredErrorPaths } : {}),
            ...(reconciled ? { isAutoPropertyDto: reconciled.isAutoPropertyDto } : {}),
            symbols: reconciled ? reconciled.symbols : [],
            linkedTestFiles: linkedTestsMap.get(file.path) ?? [],
            excluded: false,
          };
          advisoryInputs.push(input);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Failed to parse .NET coverage reports: ${message}`);
      }
    }
  }

  // --- Flutter / Dart ingestion + zero-SDK AST reconciliation ---
  const dartProjects = detection.projects.filter((p) => p.ecosystem === "flutter-dart");
  if (dartProjects.length > 0) {
    const requireFlutter = dartProjects.some((p) => p.isFlutter);
    const sdkProbe = detectDartFlutterSdkOnPath(options.dartSdkPathEnv ?? process.env.PATH ?? "", {
      requireFlutter,
    });
    if (sdkProbe.setupHint) {
      warnings.push(sdkProbe.setupHint);
    }
  }

  if (dartReports.length > 0) {
    const parsedDartReports: ParsedDartCoverageReport[] = [];
    for (const report of dartReports) {
      if (report.format !== "lcov") {
        continue;
      }
      try {
        const content = readFileSync(report.path, "utf8");
        const baseDir = inferReportBaseDir(report.relativePath);
        const parsed = parseDartLcov(content, {
          pathRebaser: baseDir ? pathRebaser.withBaseDir(baseDir) : pathRebaser,
          reportPath: report.path,
        });
        parsedDartReports.push(parsed);
        for (const parseWarning of parsed.warnings) {
          warnings.push(`Dart LCOV warning (${report.relativePath}): ${parseWarning}`);
        }
        reportInfos.push({
          format: "lcov",
          ecosystem: "flutter-dart",
          path: report.path,
          generatedAt: new Date(report.mtimeMs).toISOString(),
          isStale: false,
          fileCount: parsed.files.filter(
            (f) => sourceFileSet.has(f.path) && !excludedSet.has(f.path),
          ).length,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        warnings.push(`Failed to parse Dart LCOV report ${report.relativePath}: ${message}`);
      }
    }

    if (parsedDartReports.length > 0) {
      const aggregatedDart = aggregateDartLcovReports(parsedDartReports);
      if (!aggregatedDart.hasBranchRecords && aggregatedDart.files.length > 0) {
        warnings.push(
          "Flutter/Dart lcov.info contains line hits (DA:) without branch records (BRDA:). Degrading gracefully to line coverage and AST-informed error-path/guard checks.",
        );
      }

      const dartCandidates: ParsedDartFileCoverage[] = [];
      for (const file of aggregatedDart.files) {
        if (
          !sourceFileSet.has(file.path) ||
          excludedSet.has(file.path) ||
          seenFilePaths.has(file.path)
        ) {
          continue;
        }
        seenFilePaths.add(file.path);
        dartCandidates.push(file);
      }

      const dartSourceInputs: DartSourceInput[] = [];
      const dartCoverageByPath = new Map<string, ParsedDartFileCoverage>();
      for (const file of dartCandidates) {
        dartCoverageByPath.set(file.path, file);
        try {
          const sourceText = readFileSync(path.join(workspacePath, file.path), "utf8");
          dartSourceInputs.push({ filePath: file.path, sourceText });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(
            `Failed to read Dart source ${file.path} for AST analysis; using coverage-only record: ${message}`,
          );
        }
      }

      const reconciledDartByPath = new Map<string, ReconciledDartFile>();
      if (dartSourceInputs.length > 0) {
        try {
          const reconciledList = analyzeDartFiles(dartSourceInputs, dartCoverageByPath);
          for (const reconciled of reconciledList) {
            reconciledDartByPath.set(reconciled.filePath, reconciled);
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          warnings.push(
            `Dart AST analysis failed; falling back to coverage-only records: ${message}`,
          );
        }
      }

      for (const file of dartCandidates) {
        const reconciled = reconciledDartByPath.get(file.path);
        const input: AdvisoryEngineInput = {
          relativePath: file.path,
          ecosystem: "flutter-dart",
          ...(file.wasRebased ? { sourceRebasedFrom: file.rawPath } : {}),
          gitChurn90d: churnMap.get(file.path) ?? 0,
          changedLinesInDiff: diffLinesMap.get(file.path) ?? [],
          isCoverageStale: false,
          ...(file.reportPath ? { coverageReportPath: file.reportPath } : {}),
          executedLines: file.coveredLines,
          uncoveredLines: file.uncoveredLines,
          lineHits: toStringKeyedLineHits(file.lineHits),
          totalLines: file.totalLines,
          lineCoveragePct: file.lineCoveragePct,
          totalBranches: file.totalBranches,
          coveredBranches: file.coveredBranches,
          branchCoveragePct: file.branchCoveragePct,
          branches: reconciled ? reconciled.branches : [],
          ...(reconciled ? { partialBranches: reconciled.partialBranches } : {}),
          ...(reconciled ? { uncoveredErrorPaths: reconciled.uncoveredErrorPaths } : {}),
          symbols: reconciled ? reconciled.symbols : [],
          linkedTestFiles: linkedTestsMap.get(file.path) ?? [],
          excluded: false,
        };
        advisoryInputs.push(input);
      }
    }
  }

  // Check coverage staleness against source mtimes prior to ranking.
  const stalenessResult = checkWorkspaceStaleness(
    advisoryInputs.map((input) => ({
      filePath: path.join(workspacePath, input.relativePath),
      reportPath: input.coverageReportPath ?? null,
    })),
  );

  const staleReportPaths = new Set<string>();
  for (let i = 0; i < advisoryInputs.length; i += 1) {
    const input = advisoryInputs[i];
    const staleness = stalenessResult.results[i];
    if (!input || !staleness) {
      continue;
    }
    input.isCoverageStale = staleness.isCoverageStale;
    if (staleness.sourceMtimeMs !== null) {
      input.sourceMtimeMs = staleness.sourceMtimeMs;
    }
    if (staleness.reportMtimeMs !== null) {
      input.reportMtimeMs = staleness.reportMtimeMs;
    }
    if (staleness.isCoverageStale && input.coverageReportPath) {
      staleReportPaths.add(input.coverageReportPath);
    }
  }

  for (const info of reportInfos) {
    if (staleReportPaths.has(info.path)) {
      info.isStale = true;
    }
  }

  // Score symbols/files, attach V1 deterministic advisories, and sort by riskScore desc (path asc tie-break).
  const ranked = rankAndAdviseFiles(advisoryInputs);
  const fileRecords = ranked.files;

  const testingSetupGaps = detectTestingSetupGaps({
    workspacePath,
    projects: detection.projects,
    sourceFiles: detection.sourceFiles,
    excludedFiles: detection.excludedFiles,
    reports: detection.reports,
  });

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
    testingSetupGaps,
  };

  const validated = WorkspaceAnalysisSchema.parse(analysis);
  return options.diffOnly ? filterWorkspaceAnalysisByDiff(validated) : validated;
}
