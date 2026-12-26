import path from "node:path";
import { parseArgs } from "node:util";
import {
  type AnalyzeWorkspaceOptions,
  analyzeWorkspace,
  formatMarkdownChecklist,
  formatWorkspaceJson,
} from "@ata/server";
import type { WorkspaceAnalysis } from "@ata/shared";

export type ScanOutputFormat = "json" | "markdown";

export interface ParsedScanArgs {
  workspacePath: string;
  diff: boolean;
  baseBranch?: string;
  reportPaths: string[];
  format: ScanOutputFormat;
  failOnHighRisk: boolean;
  help: boolean;
}

export interface RunScanOptions {
  /** Override stdout writer (useful in tests). */
  stdout?: (output: string) => void;
  /** Optional Roslyn bridge overrides (useful in tests). */
  roslynOptions?: AnalyzeWorkspaceOptions["roslynOptions"];
}

export interface ScanResult {
  args: ParsedScanArgs;
  analysis?: WorkspaceAnalysis;
  output?: string;
  exitCode: 0 | 1;
}

export const HIGH_RISK_SYMBOL_THRESHOLD = 10;

export function formatScanHelpText(): string {
  return [
    "AppTestingAdvisor (ata scan) — Headless coverage & blind-spot analysis",
    "",
    "Usage:",
    "  ata scan [repo-path] [options]",
    "",
    "Options:",
    "      --diff               Analyze only files changed in the current Git diff",
    "      --base <ref>         Git base ref for diff detection (e.g. main, origin/main)",
    "  -r, --report <path>      Coverage report file, directory, or dir/* glob (repeatable)",
    "  -f, --format <format>    Output format: json | markdown (default: json)",
    "      --fail-on-high-risk  Exit with code 1 when high-severity advisories or high-risk symbols are found",
    "  -h, --help               Show this help message",
    "",
  ].join("\n");
}

/**
 * Parses arguments for `ata scan [repo-path] ...`.
 */
export function parseScanArgs(argv: readonly string[]): ParsedScanArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      diff: { type: "boolean", default: false },
      base: { type: "string" },
      report: { type: "string", short: "r", multiple: true },
      format: { type: "string", short: "f", default: "json" },
      "fail-on-high-risk": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  if (positionals.length > 1) {
    throw new Error(
      `Expected at most one [repo-path] positional argument for "ata scan", got ${positionals.length}.`,
    );
  }

  const rawFormat = values.format.trim().toLowerCase();
  if (rawFormat !== "json" && rawFormat !== "markdown") {
    throw new Error(`Invalid --format value "${values.format}". Expected "json" or "markdown".`);
  }

  const workspacePath = path.resolve(positionals[0] ?? process.cwd());
  const reportPaths = values.report ? values.report.map((r) => r.trim()).filter(Boolean) : [];
  const baseBranch = values.base?.trim() || undefined;

  return {
    workspacePath,
    diff: Boolean(values.diff),
    ...(baseBranch ? { baseBranch } : {}),
    reportPaths,
    format: rawFormat,
    failOnHighRisk: Boolean(values["fail-on-high-risk"]),
    help: Boolean(values.help),
  };
}

/**
 * Returns true when an analysis contains high/critical advisories or high-risk symbols.
 */
export function hasHighRiskFindings(analysis: WorkspaceAnalysis): boolean {
  for (const file of analysis.files) {
    if (
      file.advisories.some(
        (advisory) => advisory.severity === "high" || advisory.severity === "critical",
      )
    ) {
      return true;
    }
    if (file.symbols.some((symbol) => symbol.riskScore >= HIGH_RISK_SYMBOL_THRESHOLD)) {
      return true;
    }
  }
  return false;
}

/**
 * Runs headless workspace analysis with zero HTTP server startup and prints clean
 * JSON or Markdown to stdout.
 */
export async function runScan(
  argv: readonly string[],
  options: RunScanOptions = {},
): Promise<ScanResult> {
  const writeOutput = options.stdout ?? ((output: string) => process.stdout.write(output));
  const args = parseScanArgs(argv);

  if (args.help) {
    const help = `${formatScanHelpText()}\n`;
    writeOutput(help);
    return { args, output: help, exitCode: 0 };
  }

  const analysis = await analyzeWorkspace(args.workspacePath, {
    ...(args.reportPaths.length > 0 ? { reportPaths: args.reportPaths } : {}),
    ...(args.baseBranch ? { baseBranch: args.baseBranch } : {}),
    diffOnly: args.diff,
    ...(options.roslynOptions ? { roslynOptions: options.roslynOptions } : {}),
  });

  const output =
    args.format === "markdown"
      ? formatMarkdownChecklist(analysis, { diffOnly: args.diff })
      : formatWorkspaceJson(analysis);

  writeOutput(output);

  const shouldFail = args.failOnHighRisk && hasHighRiskFindings(analysis);
  return {
    args,
    analysis,
    output,
    exitCode: shouldFail ? 1 : 0,
  };
}
