import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type MutantStatus, type SurvivingMutant, SurvivingMutantSchema } from "@ata/shared";

const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_AVAILABILITY_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

export const STRYKER_NET_SETUP_HINT =
  "Stryker.NET is not installed. Install globally with: dotnet tool install -g dotnet-stryker (or locally via: dotnet new tool-manifest && dotnet tool install dotnet-stryker)";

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

export interface StrykerNetPosition {
  line: number;
  column?: number;
}

export interface StrykerNetLocation {
  start: StrykerNetPosition;
  end?: StrykerNetPosition;
}

export interface StrykerNetMutantEntry {
  id: string;
  mutatorName: string;
  replacement?: string;
  description?: string;
  location: StrykerNetLocation;
  status: string;
  statusReason?: string;
  static?: boolean;
}

export interface StrykerNetFileReport {
  language?: string;
  source?: string;
  mutants: StrykerNetMutantEntry[];
}

export interface StrykerNetJsonReport {
  schemaVersion?: string;
  thresholds?: { high?: number; low?: number; break?: number | null };
  projectRoot?: string;
  files: Record<string, StrykerNetFileReport>;
}

export interface ParseStrykerNetReportOptions {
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

export interface StrykerNetAvailability {
  available: boolean;
  command: string;
  args: string[];
  scope?: "local" | "global";
  setupHint?: string;
}

export interface StrykerNetCommand {
  command: string;
  args: string[];
  cwd: string;
}

export interface StrykerNetProcessRequest {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface StrykerNetProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  aborted?: boolean;
}

export type StrykerNetProcessRunner = (
  request: StrykerNetProcessRequest,
) => Promise<StrykerNetProcessResult>;

export interface CheckStrykerNetAvailabilityOptions {
  /** Override `dotnet` executable name/path (default: `"dotnet"`). */
  dotnetCommand?: string;
  /** Injectable process runner for testing `dotnet tool list` checks. */
  runner?: StrykerNetProcessRunner;
  /** Timeout for `dotnet tool list` probes in milliseconds (default: `10_000`). */
  timeoutMs?: number;
}

export interface BuildStrykerNetCommandOptions {
  /** Override `dotnet` executable name/path (default: `"dotnet"`). */
  dotnetCommand?: string;
  /** Optional Stryker.NET config file path relative to `workspaceRoot`. */
  configPath?: string;
  /** Optional output directory relative to `workspaceRoot`. */
  outputPath?: string;
}

export interface RunStrykerNetOptions extends BuildStrykerNetCommandOptions {
  /** Explicit path to the generated Stryker.NET JSON report. */
  reportPath?: string;
  /** Execution timeout in milliseconds (default: `180_000`). */
  timeoutMs?: number;
  /** Optional `AbortSignal` for cancellation. */
  signal?: AbortSignal;
  /** Injectable process runner for testing. */
  runner?: StrykerNetProcessRunner;
  /** Optional path rebaser for normalizing reported file paths. */
  pathRebaser?: { rebase(rawPath: string): string | null };
  /** Skip checking `dotnet-stryker` availability before invoking the runner. */
  skipAvailabilityCheck?: boolean;
}

export interface RunStrykerNetResult {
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
    throw new Error("Target file path for Stryker.NET mutation run must not be empty.");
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
  mutant: StrykerNetMutantEntry,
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

function parseReportInput(json: string | StrykerNetJsonReport): StrykerNetJsonReport {
  const parsed: unknown = typeof json === "string" ? JSON.parse(json) : json;
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    !("files" in parsed) ||
    typeof (parsed as { files?: unknown }).files !== "object" ||
    (parsed as { files?: unknown }).files === null
  ) {
    throw new Error("Invalid Stryker.NET JSON report: missing `files` object.");
  }
  return parsed as StrykerNetJsonReport;
}

/**
 * Parses a Stryker.NET `mutation-testing-report-schema` JSON report into normalized
 * `@ata/shared` {@link SurvivingMutant} records.
 *
 * By default, only `"Survived"` and `"NoCoverage"` mutants are returned.
 * Pass `{ includeAllStatuses: true }` to inspect all recognized statuses.
 */
export function parseStrykerNetReport(
  json: string | StrykerNetJsonReport,
  options: ParseStrykerNetReportOptions = {},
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

function createAbortError(message: string): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function runSpawnProcess(request: StrykerNetProcessRequest): Promise<StrykerNetProcessResult> {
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

async function hasToolManifestEntry(workspaceRoot: string): Promise<boolean> {
  const candidates = [
    join(workspaceRoot, ".config", "dotnet-tools.json"),
    join(workspaceRoot, "dotnet-tools.json"),
  ];

  for (const manifestPath of candidates) {
    if (!existsSync(manifestPath)) {
      continue;
    }
    try {
      const content = await readFile(manifestPath, "utf8");
      const manifest = JSON.parse(content) as { tools?: Record<string, unknown> };
      if (manifest.tools && "dotnet-stryker" in manifest.tools) {
        return true;
      }
    } catch {
      // Ignore malformed manifest and fall back to `dotnet tool list`.
    }
  }

  return false;
}

function stdoutMentionsStryker(stdout: string): boolean {
  return /\bdotnet-stryker\b/i.test(stdout);
}

/**
 * Checks whether `dotnet-stryker` is available locally (tool manifest or `dotnet tool list --local`)
 * or globally (`dotnet tool list --global`). Never throws on missing `dotnet` CLI or tool.
 */
export async function checkStrykerNetAvailability(
  workspaceRoot: string,
  options: CheckStrykerNetAvailabilityOptions = {},
): Promise<StrykerNetAvailability> {
  const cwd = resolve(workspaceRoot);
  const command = options.dotnetCommand ?? "dotnet";
  const baseArgs = ["stryker"];

  if (await hasToolManifestEntry(cwd)) {
    return {
      available: true,
      command,
      args: baseArgs,
      scope: "local",
    };
  }

  const runner = options.runner ?? runSpawnProcess;
  const timeoutMs = options.timeoutMs ?? DEFAULT_AVAILABILITY_TIMEOUT_MS;

  for (const scope of ["local", "global"] as const) {
    try {
      const result = await runner({
        command,
        args: ["tool", "list", `--${scope}`],
        cwd,
        timeoutMs,
      });
      if (result.exitCode === 0 && stdoutMentionsStryker(result.stdout)) {
        return {
          available: true,
          command,
          args: baseArgs,
          scope,
        };
      }
    } catch {
      return {
        available: false,
        command,
        args: baseArgs,
        setupHint: STRYKER_NET_SETUP_HINT,
      };
    }
  }

  return {
    available: false,
    command,
    args: baseArgs,
    setupHint: STRYKER_NET_SETUP_HINT,
  };
}

/**
 * Builds a shell-safe `{ command, args, cwd }` invocation for single-file Stryker.NET runs.
 * Rejects path traversal, absolute paths, null bytes, and flag-like filenames.
 */
export function buildStrykerNetCommand(
  workspaceRoot: string,
  relativeFile: string,
  options: BuildStrykerNetCommandOptions = {},
): StrykerNetCommand {
  const cwd = resolve(workspaceRoot);
  const safeRelativeFile = sanitizeRelativeMutatePath(cwd, relativeFile);
  const args = ["stryker", "--mutate", safeRelativeFile, "--reporter", "json"];

  if (options.configPath) {
    const safeConfigPath = sanitizeRelativeMutatePath(cwd, options.configPath);
    args.push("--config-file", safeConfigPath);
  }

  if (options.outputPath) {
    const safeOutputPath = sanitizeRelativeMutatePath(cwd, options.outputPath);
    args.push("--output", safeOutputPath);
  }

  return {
    command: options.dotnetCommand ?? "dotnet",
    args,
    cwd,
  };
}

async function findLatestStrykerNetReport(searchRoot: string): Promise<string | null> {
  if (!existsSync(searchRoot)) {
    return null;
  }

  const directCandidates = [
    join(searchRoot, "reports", "mutation-report.json"),
    join(searchRoot, "mutation-report.json"),
  ];
  for (const candidate of directCandidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  const found: Array<{ path: string; mtimeMs: number }> = [];
  const entries = await readdir(searchRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const subCandidates = [
      join(searchRoot, entry.name, "reports", "mutation-report.json"),
      join(searchRoot, entry.name, "mutation-report.json"),
    ];
    for (const candidate of subCandidates) {
      if (existsSync(candidate)) {
        const info = await stat(candidate);
        found.push({ path: candidate, mtimeMs: info.mtimeMs });
      }
    }
  }

  if (found.length === 0) {
    return null;
  }

  found.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path));
  return found[0]?.path ?? null;
}

/**
 * Executes a scoped single-file Stryker.NET mutation run (`shell: false`) with timeout
 * and `AbortSignal` support, then reads and parses the generated JSON report.
 */
export async function runStrykerNetForFile(
  workspaceRoot: string,
  relativeFile: string,
  options: RunStrykerNetOptions = {},
): Promise<RunStrykerNetResult> {
  const cwd = resolve(workspaceRoot);
  const outputRoot = options.outputPath
    ? resolve(cwd, sanitizeRelativeMutatePath(cwd, options.outputPath))
    : join(cwd, "StrykerOutput");
  const defaultReportPath = options.reportPath
    ? resolve(options.reportPath)
    : join(outputRoot, "reports", "mutation-report.json");

  if (options.signal?.aborted) {
    throw createAbortError("Stryker.NET mutation run was aborted before start.");
  }

  const shouldCheckAvailability =
    options.skipAvailabilityCheck === undefined
      ? options.runner === undefined
      : !options.skipAvailabilityCheck;

  if (shouldCheckAvailability) {
    const availability = await checkStrykerNetAvailability(cwd, {
      dotnetCommand: options.dotnetCommand,
      runner: options.runner,
    });
    if (!availability.available) {
      return {
        mutants: [],
        survivingMutants: [],
        reportPath: defaultReportPath,
        setupHint: availability.setupHint,
      };
    }
  }

  const cmd = buildStrykerNetCommand(cwd, relativeFile, {
    dotnetCommand: options.dotnetCommand,
    configPath: options.configPath,
    outputPath: options.outputPath,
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
    throw createAbortError("Stryker.NET mutation run was cancelled.");
  }
  if (result.timedOut) {
    throw new Error(`Stryker.NET mutation run timed out after ${timeoutMs}ms.`);
  }

  const resolvedReportPath = options.reportPath
    ? resolve(options.reportPath)
    : ((await findLatestStrykerNetReport(outputRoot)) ?? defaultReportPath);

  if (!existsSync(resolvedReportPath)) {
    const stderrDetail = result.stderr.trim();
    throw new Error(
      `Stryker.NET exited with code ${String(result.exitCode)} and no mutation report was found at ${resolvedReportPath}.${stderrDetail ? ` ${stderrDetail}` : ""}`,
    );
  }

  const reportContent = await readFile(resolvedReportPath, "utf8");
  const mutants = parseStrykerNetReport(reportContent, {
    targetFile: relativeFile,
    pathRebaser: options.pathRebaser,
    includeAllStatuses: true,
  });
  const survivingMutants = mutants.filter((m) => ACTIVE_MUTANT_STATUSES.has(m.status));

  return {
    mutants,
    survivingMutants,
    reportPath: resolvedReportPath,
  };
}
