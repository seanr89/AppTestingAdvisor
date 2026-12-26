import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type MutantStatus, type SurvivingMutant, SurvivingMutantSchema } from "@ata/shared";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const DEFAULT_REPORT_RELATIVE_PATH = join("reports", "mutation", "mutation.json");

export const STRYKER_JS_SETUP_HINT =
  "StrykerJS is not installed in this workspace. Install it with: pnpm add -D @stryker-mutator/core @stryker-mutator/vitest-runner";

const ACTIVE_MUTANT_STATUSES = new Set<MutantStatus>(["Survived", "NoCoverage"]);

const STATUS_LOOKUP = new Map<string, MutantStatus>([
  ["killed", "Killed"],
  ["survived", "Survived"],
  ["timeout", "Timeout"],
  ["nocoverage", "NoCoverage"],
  ["no-coverage", "NoCoverage"],
  ["no coverage", "NoCoverage"],
  ["runtimeerror", "RuntimeError"],
  ["runtime-error", "RuntimeError"],
  ["compileerror", "CompileError"],
  ["compile-error", "CompileError"],
  ["ignored", "Ignored"],
  ["pending", "Pending"],
]);

const BOUNDARY_OPERATOR_PAIRS: ReadonlyArray<readonly [string, string]> = [
  [">=", ">"],
  [">", ">="],
  ["<=", "<"],
  ["<", "<="],
];

export interface StrykerPosition {
  line: number;
  column?: number;
}

export interface StrykerLocation {
  start: StrykerPosition;
  end?: StrykerPosition;
}

export interface StrykerMutantEntry {
  id: string;
  mutatorName: string;
  replacement?: string;
  description?: string;
  location: StrykerLocation;
  status: string;
  statusReason?: string;
  static?: boolean;
}

export interface StrykerFileReport {
  language?: string;
  source?: string;
  mutants: StrykerMutantEntry[];
}

export interface StrykerJsonReport {
  schemaVersion?: string;
  thresholds?: { high?: number; low?: number; break?: number | null };
  projectRoot?: string;
  files: Record<string, StrykerFileReport>;
}

export interface ParseStrykerJsReportOptions {
  /** Optional path rebaser (compatible with `@ata/core`'s `PathRebaser`). */
  pathRebaser?: { rebase(rawPath: string): string | null };
  /** Optional target file path (workspace-relative or project-relative) to filter mutants to. */
  targetFile?: string;
  /**
   * When `true`, returns mutants of every recognized status.
   * When `false` (default), filters to `"Survived"` and `"NoCoverage"` mutants.
   */
  includeAllStatuses?: boolean;
}

export interface StrykerJsAvailability {
  available: boolean;
  command: string;
  args: string[];
  binPath?: string;
  setupHint?: string;
}

export interface StrykerJsCommand {
  command: string;
  args: string[];
  cwd: string;
}

export interface StrykerProcessRequest {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface StrykerProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
}

export type StrykerProcessRunner = (
  request: StrykerProcessRequest,
) => Promise<StrykerProcessResult>;

export interface BuildStrykerJsCommandOptions {
  /** Optional Stryker config file path relative to `workspaceRoot`. */
  configPath?: string;
  /** Optional reporters list passed via `--reporters` (comma-joined). */
  reporters?: readonly string[];
}

export interface RunStrykerJsOptions extends BuildStrykerJsCommandOptions {
  /** Custom path to Stryker JSON report (defaults to `<workspaceRoot>/reports/mutation/mutation.json`). */
  reportPath?: string;
  /** Execution timeout in milliseconds (default: `120_000`). */
  timeoutMs?: number;
  /** Optional `AbortSignal` for cancellation. */
  signal?: AbortSignal;
  /** Injectable process runner for testing. */
  runner?: StrykerProcessRunner;
  /** Optional path rebaser for normalizing reported file paths. */
  pathRebaser?: { rebase(rawPath: string): string | null };
  /** Skip checking `node_modules/.bin/stryker` / `package.json` before invoking the runner. */
  skipAvailabilityCheck?: boolean;
}

export interface RunStrykerJsResult {
  mutants: SurvivingMutant[];
  survivingMutants: SurvivingMutant[];
  reportPath: string;
  setupHint?: string;
}

function normalizePosixPath(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
}

function normalizeMutantStatus(rawStatus: string): MutantStatus | null {
  const key = rawStatus.trim().toLowerCase();
  return STATUS_LOOKUP.get(key) ?? null;
}

function sanitizeRelativeMutatePath(workspaceRoot: string, relativeFile: string): string {
  const trimmed = relativeFile.trim();
  if (trimmed.length === 0) {
    throw new Error("Target file path for StrykerJS mutation run must not be empty.");
  }
  if (trimmed.includes("\0")) {
    throw new Error("Target file path must not contain null bytes.");
  }
  if (trimmed.startsWith("-")) {
    throw new Error(`Invalid target file path (must not start with '-'): ${trimmed}`);
  }
  if (isAbsolute(trimmed)) {
    throw new Error(`Target file path must be relative to workspace root: ${trimmed}`);
  }

  const rootResolved = resolve(workspaceRoot);
  const targetResolved = resolve(rootResolved, trimmed);
  const rel = relative(rootResolved, targetResolved);
  if (rel.length === 0 || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Target file path escapes workspace root: ${trimmed}`);
  }

  return normalizePosixPath(rel);
}

function matchesTargetFile(
  rawFilePath: string,
  targetFile: string,
  pathRebaser?: { rebase(rawPath: string): string | null },
): boolean {
  const normalizedTarget = normalizePosixPath(pathRebaser?.rebase(targetFile) ?? targetFile);
  const normalizedCandidate = normalizePosixPath(pathRebaser?.rebase(rawFilePath) ?? rawFilePath);

  if (normalizedCandidate === normalizedTarget) {
    return true;
  }

  return (
    normalizedCandidate.endsWith(`/${normalizedTarget}`) ||
    normalizedTarget.endsWith(`/${normalizedCandidate}`)
  );
}

function extractSourceSlice(
  source: string | undefined,
  startLine: number,
  startColumn: number | undefined,
  endLine: number,
  endColumn: number | undefined,
): string | undefined {
  if (typeof source !== "string" || source.length === 0) {
    return undefined;
  }

  const lines = source.split(/\r?\n/);
  const clampedStartLine = Math.max(1, Math.min(startLine, lines.length));
  const clampedEndLine = Math.max(clampedStartLine, Math.min(endLine, lines.length));

  if (clampedStartLine === clampedEndLine) {
    const lineText = lines[clampedStartLine - 1] ?? "";
    const startIdx =
      startColumn !== undefined && startColumn > 0 ? Math.min(startColumn - 1, lineText.length) : 0;
    const endIdx =
      endColumn !== undefined && endColumn > 0
        ? Math.max(startIdx, Math.min(endColumn - 1, lineText.length))
        : lineText.length;
    const sliced = lineText.slice(startIdx, endIdx).trim();
    return sliced.length > 0 ? sliced : lineText.trim() || undefined;
  }

  const parts: string[] = [];
  for (let lineNo = clampedStartLine; lineNo <= clampedEndLine; lineNo += 1) {
    const lineText = lines[lineNo - 1] ?? "";
    if (lineNo === clampedStartLine) {
      const startIdx =
        startColumn !== undefined && startColumn > 0
          ? Math.min(startColumn - 1, lineText.length)
          : 0;
      parts.push(lineText.slice(startIdx));
    } else if (lineNo === clampedEndLine) {
      const endIdx =
        endColumn !== undefined && endColumn > 0
          ? Math.min(endColumn - 1, lineText.length)
          : lineText.length;
      parts.push(lineText.slice(0, endIdx));
    } else {
      parts.push(lineText);
    }
  }

  const joined = parts.join("\n").trim();
  return joined.length > 0 ? joined : undefined;
}

function isBoundaryFlip(original: string | undefined, replacement: string | undefined): boolean {
  if (!original || !replacement) {
    return false;
  }
  return BOUNDARY_OPERATOR_PAIRS.some(
    ([fromOp, toOp]) =>
      original.includes(fromOp) && replacement.includes(toOp) && original !== replacement,
  );
}

function buildMutantDescription(
  mutant: StrykerMutantEntry,
  status: MutantStatus,
  original: string | undefined,
  replacement: string | undefined,
): string | undefined {
  const existing = mutant.description?.trim();
  const hasBoundaryFlip = isBoundaryFlip(original, replacement);

  if (existing && existing.length > 0) {
    if (hasBoundaryFlip && original && replacement && !existing.includes(original)) {
      return `${existing} (${original} -> ${replacement})`;
    }
    return existing;
  }

  if (hasBoundaryFlip && original && replacement) {
    const label =
      status === "NoCoverage" ? "Uncovered boundary mutation" : "Boundary flip survived";
    return `${label}: ${original} -> ${replacement}`;
  }

  if (original && replacement) {
    return `${mutant.mutatorName}: ${original} -> ${replacement}`;
  }

  if (replacement) {
    return `${mutant.mutatorName}: replaced with ${replacement}`;
  }

  return mutant.statusReason?.trim() || undefined;
}

function parseReportInput(json: string | StrykerJsonReport): StrykerJsonReport {
  const parsed: unknown = typeof json === "string" ? JSON.parse(json) : json;
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    !("files" in parsed) ||
    typeof (parsed as { files?: unknown }).files !== "object" ||
    (parsed as { files?: unknown }).files === null
  ) {
    throw new Error("Invalid StrykerJS JSON report: missing `files` object.");
  }
  return parsed as StrykerJsonReport;
}

/**
 * Parses a StrykerJS `mutation-testing-elements` JSON report into normalized
 * `@ata/shared` {@link SurvivingMutant} records.
 *
 * By default, only `"Survived"` and `"NoCoverage"` mutants are returned.
 * Pass `{ includeAllStatuses: true }` to inspect all recognized statuses.
 */
export function parseStrykerJsReport(
  json: string | StrykerJsonReport,
  options: ParseStrykerJsReportOptions = {},
): SurvivingMutant[] {
  const report = parseReportInput(json);
  const includeAll = options.includeAllStatuses ?? false;
  const results: SurvivingMutant[] = [];

  for (const [rawFilePath, fileEntry] of Object.entries(report.files)) {
    if (!fileEntry || !Array.isArray(fileEntry.mutants)) {
      continue;
    }

    if (
      options.targetFile !== undefined &&
      !matchesTargetFile(rawFilePath, options.targetFile, options.pathRebaser)
    ) {
      continue;
    }

    for (const mutant of fileEntry.mutants) {
      if (!mutant || typeof mutant.status !== "string") {
        continue;
      }

      const status = normalizeMutantStatus(mutant.status);
      if (status === null) {
        continue;
      }

      if (!includeAll && !ACTIVE_MUTANT_STATUSES.has(status)) {
        continue;
      }

      const rawStartLine = mutant.location?.start?.line ?? 1;
      const startLine = Math.max(1, Math.trunc(rawStartLine));
      const rawEndLine = mutant.location?.end?.line ?? startLine;
      const endLine = Math.max(startLine, Math.trunc(rawEndLine));

      const rawStartCol = mutant.location?.start?.column;
      const startColumn =
        typeof rawStartCol === "number" && Number.isFinite(rawStartCol)
          ? Math.max(0, Math.trunc(rawStartCol))
          : undefined;
      const rawEndCol = mutant.location?.end?.column;
      const endColumn =
        typeof rawEndCol === "number" && Number.isFinite(rawEndCol)
          ? Math.max(0, Math.trunc(rawEndCol))
          : undefined;

      const original = extractSourceSlice(
        fileEntry.source,
        startLine,
        rawStartCol,
        endLine,
        rawEndCol,
      );
      const replacement = typeof mutant.replacement === "string" ? mutant.replacement : undefined;
      const description = buildMutantDescription(mutant, status, original, replacement);

      const id = String(mutant.id ?? "").trim() || `${mutant.mutatorName}:${startLine}`;
      const mutatorName = String(mutant.mutatorName ?? "").trim() || "UnknownMutator";

      const normalized: SurvivingMutant = {
        id,
        mutatorName,
        status,
        startLine,
        endLine,
      };
      if (original !== undefined) {
        normalized.original = original;
      }
      if (replacement !== undefined) {
        normalized.replacement = replacement;
      }
      if (description !== undefined) {
        normalized.description = description;
      }
      if (startColumn !== undefined) {
        normalized.startColumn = startColumn;
      }
      if (endColumn !== undefined) {
        normalized.endColumn = endColumn;
      }

      results.push(SurvivingMutantSchema.parse(normalized));
    }
  }

  return results;
}

/**
 * Gracefully checks whether StrykerJS is installed inside `workspaceRoot`
 * (via `node_modules/.bin/stryker` or `@stryker-mutator/core` in `package.json`).
 */
export async function checkStrykerJsAvailability(
  workspaceRoot: string,
): Promise<StrykerJsAvailability> {
  const root = resolve(workspaceRoot);
  const binName = process.platform === "win32" ? "stryker.cmd" : "stryker";
  const localBinPath = join(root, "node_modules", ".bin", binName);
  const baseCommand = "npx";
  const baseArgs = ["--no-install", "stryker"];

  if (existsSync(localBinPath)) {
    return {
      available: true,
      command: baseCommand,
      args: baseArgs,
      binPath: localBinPath,
    };
  }

  const packageJsonPath = join(root, "package.json");
  if (existsSync(packageJsonPath)) {
    try {
      const content = await readFile(packageJsonPath, "utf8");
      const pkg = JSON.parse(content) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (
        pkg.devDependencies?.["@stryker-mutator/core"] !== undefined ||
        pkg.dependencies?.["@stryker-mutator/core"] !== undefined
      ) {
        return {
          available: true,
          command: baseCommand,
          args: baseArgs,
        };
      }
    } catch {
      // Treat unreadable/malformed package.json as unavailable with setup guidance.
    }
  }

  return {
    available: false,
    command: baseCommand,
    args: baseArgs,
    setupHint: STRYKER_JS_SETUP_HINT,
  };
}

/**
 * Builds a shell-safe `{ command, args, cwd }` invocation for single-file StrykerJS runs.
 * Rejects path traversal, absolute paths, null bytes, and flag-like filenames.
 */
export function buildStrykerJsCommand(
  workspaceRoot: string,
  relativeFile: string,
  options: BuildStrykerJsCommandOptions = {},
): StrykerJsCommand {
  const cwd = resolve(workspaceRoot);
  const safeRelativeFile = sanitizeRelativeMutatePath(cwd, relativeFile);
  const args = ["--no-install", "stryker", "run", "--mutate", safeRelativeFile];

  if (options.reporters && options.reporters.length > 0) {
    args.push("--reporters", options.reporters.join(","));
  }

  if (options.configPath) {
    const safeConfigPath = sanitizeRelativeMutatePath(cwd, options.configPath);
    args.push(safeConfigPath);
  }

  return {
    command: "npx",
    args,
    cwd,
  };
}

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function runSpawnProcess(request: StrykerProcessRequest): Promise<StrykerProcessResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (request.signal?.aborted) {
      resolvePromise({ exitCode: null, stdout: "", stderr: "", aborted: true });
      return;
    }

    const child = spawn(request.command, request.args, {
      cwd: request.cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const cleanup = (): void => {
      clearTimeout(timer);
      if (request.signal) {
        request.signal.removeEventListener("abort", onAbort);
      }
    };

    const terminate = (): void => {
      child.kill("SIGTERM");
      const killTimer = setTimeout(() => {
        if (!settled) {
          child.kill("SIGKILL");
        }
      }, 2_000);
      killTimer.unref();
    };

    const onAbort = (): void => {
      aborted = true;
      terminate();
    };

    if (request.signal) {
      request.signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, request.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= DEFAULT_MAX_BUFFER_BYTES) {
        stdoutChunks.push(chunk);
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= DEFAULT_MAX_BUFFER_BYTES) {
        stderrChunks.push(chunk);
      }
    });

    child.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      rejectPromise(err);
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolvePromise({
        exitCode: code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
        aborted,
      });
    });
  });
}

/**
 * Executes a scoped single-file StrykerJS mutation run (`shell: false`) with timeout
 * and `AbortSignal` support, then reads and parses the generated JSON report.
 */
export async function runStrykerJsForFile(
  workspaceRoot: string,
  relativeFile: string,
  options: RunStrykerJsOptions = {},
): Promise<RunStrykerJsResult> {
  const cwd = resolve(workspaceRoot);
  const reportPath = options.reportPath
    ? resolve(options.reportPath)
    : join(cwd, DEFAULT_REPORT_RELATIVE_PATH);

  if (options.signal?.aborted) {
    throw createAbortError("StrykerJS mutation run was aborted before start.");
  }

  const shouldCheckAvailability =
    options.skipAvailabilityCheck === undefined
      ? options.runner === undefined
      : !options.skipAvailabilityCheck;

  if (shouldCheckAvailability) {
    const availability = await checkStrykerJsAvailability(cwd);
    if (!availability.available) {
      return {
        mutants: [],
        survivingMutants: [],
        reportPath,
        setupHint: availability.setupHint,
      };
    }
  }

  const cmd = buildStrykerJsCommand(cwd, relativeFile, {
    configPath: options.configPath,
    reporters: options.reporters,
  });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const runner = options.runner ?? runSpawnProcess;

  const result = await runner({
    command: cmd.command,
    args: cmd.args,
    cwd: cmd.cwd,
    timeoutMs,
    signal: options.signal,
  });

  if (result.aborted || options.signal?.aborted) {
    throw createAbortError("StrykerJS mutation run was cancelled.");
  }
  if (result.timedOut) {
    throw new Error(`StrykerJS mutation run timed out after ${timeoutMs}ms.`);
  }

  if (!existsSync(reportPath)) {
    const stderrDetail = result.stderr.trim();
    throw new Error(
      `StrykerJS exited with code ${String(result.exitCode)} and no mutation report was found at ${reportPath}.${stderrDetail ? ` ${stderrDetail}` : ""}`,
    );
  }

  const reportContent = await readFile(reportPath, "utf8");
  const parseBaseOptions: ParseStrykerJsReportOptions = {
    targetFile: relativeFile,
    pathRebaser: options.pathRebaser,
  };
  const mutants = parseStrykerJsReport(reportContent, {
    ...parseBaseOptions,
    includeAllStatuses: true,
  });
  const survivingMutants = mutants.filter((m) => ACTIVE_MUTANT_STATUSES.has(m.status));

  return {
    mutants,
    survivingMutants,
    reportPath,
  };
}
