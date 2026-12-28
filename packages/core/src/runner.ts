import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Ecosystem, RunLogEvent, RunMode, RunStatus } from "@ata/shared";
import type { DetectedProject } from "./detector.js";
import { toPosixPath } from "./exclusions.js";
import {
  findImmediateTestSubdirs,
  isDotNetTestCsproj,
  parseSlnProjectReferences,
} from "./project-layout.js";

export const DEFAULT_RUN_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_MAX_EVENTS_PER_RUN = 1000;
export const DEFAULT_KILL_GRACE_MS = 3000;
export const DEFAULT_MAX_STORED_RUNS = 50;

const SHELL_METACHAR_PATTERN = /[;|&`$()<>]/;
const CONTROL_CHAR_PATTERN = /[\0\r\n]/;

export interface RunnerCommand {
  command: string;
  args: string[];
  cwd: string;
  ecosystem: Ecosystem;
  label: string;
}

export interface RunSnapshot {
  runId: string;
  workspacePath: string;
  ecosystem?: Ecosystem;
  mode: RunMode;
  command: string;
  args: string[];
  cwd: string;
  displayCommand: string;
  label: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  error?: string;
  eventCount: number;
  droppedEvents: number;
}

export interface RunnerManagerOptions {
  /** Default timeout in milliseconds. Defaults to 10 minutes (600_000 ms). */
  defaultTimeoutMs?: number;
  /** Maximum number of buffered `RunLogEvent` entries retained per run. Defaults to 1000. */
  maxEventsPerRun?: number;
  /** Grace period between SIGTERM and SIGKILL on cancellation/timeout. Defaults to 3000 ms. */
  killGraceMs?: number;
  /** Maximum number of completed run records retained in memory. Defaults to 50. */
  maxStoredRuns?: number;
  /** Optional async hook awaited when a run exits with code 0 before emitting final `complete`. */
  onRunCompleted?: (snapshot: RunSnapshot) => Promise<void> | void;
}

export interface StartRunOptions {
  workspacePath: string;
  command: string;
  args: readonly string[];
  cwd?: string;
  ecosystem?: Ecosystem;
  mode?: RunMode;
  label?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onRunCompleted?: (snapshot: RunSnapshot) => Promise<void> | void;
}

export interface RunSubscription {
  /** Buffered events captured atomically at subscription time. */
  events: RunLogEvent[];
  /** True if the run has already reached a terminal state. */
  isTerminal: boolean;
  /** Removes the live listener. Safe to call multiple times. */
  unsubscribe: () => void;
}

export class RunAlreadyActiveError extends Error {
  readonly workspacePath: string;
  readonly activeRunId: string;

  constructor(workspacePath: string, activeRunId: string) {
    super(`A run is already active for workspace "${workspacePath}" (runId: ${activeRunId}).`);
    this.name = "RunAlreadyActiveError";
    this.workspacePath = workspacePath;
    this.activeRunId = activeRunId;
  }
}

export class UnsafeCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeCommandError";
  }
}

export class RunNotFoundError extends Error {
  readonly runId: string;

  constructor(runId: string) {
    super(`Run not found: ${runId}`);
    this.name = "RunNotFoundError";
    this.runId = runId;
  }
}

interface PackageJsonShape {
  name?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  scripts?: Record<string, unknown>;
}

function readPackageJson(packageJsonPath: string): PackageJsonShape | null {
  try {
    const raw = readFileSync(packageJsonPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as PackageJsonShape;
    }
  } catch {
    // Missing or invalid package.json.
  }
  return null;
}

function hasDependency(pkg: PackageJsonShape, name: string): boolean {
  return (
    (typeof pkg.devDependencies === "object" &&
      pkg.devDependencies !== null &&
      name in pkg.devDependencies) ||
    (typeof pkg.dependencies === "object" && pkg.dependencies !== null && name in pkg.dependencies)
  );
}

function scriptsMention(pkg: PackageJsonShape, tool: string): boolean {
  if (typeof pkg.scripts !== "object" || pkg.scripts === null) {
    return false;
  }
  const pattern = new RegExp(`(?:^|[\\s"'/\\\\])${tool}(?:$|[\\s"'/\\\\])`, "i");
  for (const value of Object.values(pkg.scripts)) {
    if (typeof value === "string" && pattern.test(value)) {
      return true;
    }
  }
  return false;
}

function findC8ScriptArgs(pkg: PackageJsonShape): string[] | null {
  if (typeof pkg.scripts !== "object" || pkg.scripts === null) {
    return null;
  }
  const candidateKeys = ["test:coverage", "coverage", "test"];
  for (const key of candidateKeys) {
    const raw = pkg.scripts[key];
    if (typeof raw !== "string") {
      continue;
    }
    const trimmed = raw.trim();
    if (!/^c8\s+/i.test(trimmed)) {
      continue;
    }
    try {
      const parsed = parseCommandOverride(trimmed);
      if (parsed.command.toLowerCase() === "c8") {
        return ["c8", ...parsed.args];
      }
    } catch {
      // Ignore unsafe script strings and fall back to default c8 invocation.
    }
  }
  return null;
}

/**
 * Formats a command and argument list for display in logs and API responses.
 */
export function formatCommandDisplay(command: string, args: readonly string[]): string {
  const quote = (part: string): string => {
    if (part.length === 0) {
      return '""';
    }
    if (/[\s"'\\]/.test(part)) {
      return `"${part.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    return part;
  };
  return [command, ...args].map(quote).join(" ");
}

/**
 * Safely parses an explicit user-provided command override string into a parameterized
 * `{ command, args }` pair with NO shell interpolation. Rejects shell metacharacters,
 * command substitution, newlines, null bytes, and unterminated quotes.
 */
export function parseCommandOverride(raw: string): { command: string; args: string[] } {
  if (typeof raw !== "string") {
    throw new UnsafeCommandError("Command override must be a string.");
  }
  if (CONTROL_CHAR_PATTERN.test(raw)) {
    throw new UnsafeCommandError(
      "Command override must not contain control characters or newlines.",
    );
  }

  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new UnsafeCommandError("Command override must not be empty.");
  }

  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let hasToken = false;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] as string;

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
      continue;
    }

    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
        continue;
      }
      if (ch === "\\") {
        const next = trimmed[i + 1];
        if (next === undefined) {
          throw new UnsafeCommandError("Command override has a trailing escape character.");
        }
        current += next;
        i += 1;
        continue;
      }
      if (ch === "`" || (ch === "$" && (trimmed[i + 1] === "(" || trimmed[i + 1] === "{"))) {
        throw new UnsafeCommandError(
          "Command override must not contain shell expansion or command substitution.",
        );
      }
      current += ch;
      continue;
    }

    // Outside quotes
    if (SHELL_METACHAR_PATTERN.test(ch)) {
      throw new UnsafeCommandError(
        `Command override contains forbidden shell metacharacter "${ch}".`,
      );
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      hasToken = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }

    if (ch === "\\") {
      const next = trimmed[i + 1];
      if (next === undefined) {
        throw new UnsafeCommandError("Command override has a trailing escape character.");
      }
      current += next;
      hasToken = true;
      i += 1;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (inSingle || inDouble) {
    throw new UnsafeCommandError("Command override has an unterminated quote.");
  }

  if (hasToken) {
    tokens.push(current);
  }

  const [command, ...args] = tokens;
  if (!command || command.length === 0) {
    throw new UnsafeCommandError("Command override must specify an executable.");
  }

  return { command, args };
}

function scriptsMentionNodeTest(pkg: PackageJsonShape): boolean {
  if (typeof pkg.scripts !== "object" || pkg.scripts === null) {
    return false;
  }
  const pattern = /\bnode\s+(?:--[\w-]+\s+)*--test\b/i;
  for (const value of Object.values(pkg.scripts)) {
    if (typeof value === "string" && pattern.test(value)) {
      return true;
    }
  }
  return false;
}

function findRunnerConfigInDir(dir: string, tool: "vitest" | "jest"): string | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const pattern = new RegExp(`^${tool}\\.config\\.(?:ts|mts|cts|js|mjs|cjs)$`, "i");
  const match = names.sort().find((name) => pattern.test(name));
  return match ?? null;
}

function findRunnerConfigInTestSubdir(projectDir: string, tool: "vitest" | "jest"): string | null {
  if (findRunnerConfigInDir(projectDir, tool) !== null) {
    return null;
  }
  for (const subdir of findImmediateTestSubdirs(projectDir)) {
    const configFile = findRunnerConfigInDir(subdir, tool);
    if (configFile !== null) {
      return toPosixPath(path.relative(projectDir, path.join(subdir, configFile)));
    }
  }
  return null;
}

function hasAncestorDependency(
  workspaceRoot: string,
  projectDir: string,
  depName: string,
): boolean {
  let current = path.dirname(path.resolve(projectDir));
  const resolvedRoot = path.resolve(workspaceRoot);

  while (current === resolvedRoot || current.startsWith(`${resolvedRoot}${path.sep}`)) {
    const pkgPath = path.join(current, "package.json");
    if (existsSync(pkgPath)) {
      const pkg = readPackageJson(pkgPath);
      if (pkg && hasDependency(pkg, depName)) {
        return true;
      }
    }
    if (current === resolvedRoot) {
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return false;
}

function safeReadXmlFile(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) {
      return undefined;
    }
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function isWithinDir(candidatePath: string, dirPath: string): boolean {
  const rel = path.relative(path.resolve(dirPath), path.resolve(candidatePath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Infers safe, parameterized coverage test commands for detected Node/TS and .NET projects.
 */
export function detectRunnerCommands(
  workspaceRoot: string,
  projects: readonly DetectedProject[],
): RunnerCommand[] {
  const resolvedRoot = path.resolve(workspaceRoot);
  const commands: RunnerCommand[] = [];
  const dotnetTier = new Map<RunnerCommand, number>();

  const knownTestCsprojPaths = new Set<string>();
  let anyCsprojExistsOnDisk = false;
  for (const project of projects) {
    if (project.ecosystem !== "dotnet") {
      continue;
    }
    const projectDir =
      project.path === "." ? resolvedRoot : path.resolve(resolvedRoot, project.path);
    for (const manifest of project.manifests) {
      if (!manifest.endsWith(".csproj")) {
        continue;
      }
      const absPath = path.join(projectDir, manifest);
      const xml = safeReadXmlFile(absPath);
      if (xml !== undefined) {
        anyCsprojExistsOnDisk = true;
      }
      if (isDotNetTestCsproj(manifest, xml)) {
        const relCsproj =
          project.path === "." ? manifest : toPosixPath(path.posix.join(project.path, manifest));
        knownTestCsprojPaths.add(relCsproj.toLowerCase());
      }
    }
  }

  for (const project of projects) {
    const projectDir =
      project.path === "." ? resolvedRoot : path.resolve(resolvedRoot, project.path);

    if (project.ecosystem === "node-ts") {
      const pkgPath = path.join(projectDir, "package.json");
      if (!existsSync(pkgPath)) {
        continue;
      }
      const pkg = readPackageJson(pkgPath);
      if (!pkg) {
        continue;
      }

      const nestedVitestConfig = findRunnerConfigInTestSubdir(projectDir, "vitest");
      const hasVitestConfig =
        findRunnerConfigInDir(projectDir, "vitest") !== null || nestedVitestConfig !== null;
      const nestedJestConfig = findRunnerConfigInTestSubdir(projectDir, "jest");
      const hasJestConfig =
        findRunnerConfigInDir(projectDir, "jest") !== null || nestedJestConfig !== null;

      if (
        hasDependency(pkg, "vitest") ||
        scriptsMention(pkg, "vitest") ||
        (hasVitestConfig && hasAncestorDependency(resolvedRoot, projectDir, "vitest"))
      ) {
        const args = nestedVitestConfig
          ? ["vitest", "run", "--coverage", "--config", nestedVitestConfig]
          : ["vitest", "run", "--coverage"];
        commands.push({
          command: "npx",
          args,
          cwd: projectDir,
          ecosystem: "node-ts",
          label: `Vitest coverage (${project.name})`,
        });
      } else if (
        hasDependency(pkg, "jest") ||
        scriptsMention(pkg, "jest") ||
        (hasJestConfig && hasAncestorDependency(resolvedRoot, projectDir, "jest"))
      ) {
        const args = nestedJestConfig
          ? ["jest", "--coverage", "--config", nestedJestConfig]
          : ["jest", "--coverage"];
        commands.push({
          command: "npx",
          args,
          cwd: projectDir,
          ecosystem: "node-ts",
          label: `Jest coverage (${project.name})`,
        });
      } else if (hasDependency(pkg, "c8") || scriptsMention(pkg, "c8")) {
        const scriptArgs = findC8ScriptArgs(pkg);
        commands.push({
          command: "npx",
          args: scriptArgs ?? ["c8", "--reporter=lcov", "--reporter=json", "npm", "test"],
          cwd: projectDir,
          ecosystem: "node-ts",
          label: `c8 coverage (${project.name})`,
        });
      } else if (scriptsMentionNodeTest(pkg)) {
        commands.push({
          command: "node",
          args: ["--test", "--experimental-test-coverage"],
          cwd: projectDir,
          ecosystem: "node-ts",
          label: `Node test coverage (${project.name})`,
        });
      }
      continue;
    }

    if (project.ecosystem === "dotnet") {
      const slnManifests = project.manifests.filter((m) => m.endsWith(".sln"));
      if (slnManifests.length > 0) {
        for (const slnManifest of slnManifests) {
          const slnAbsPath = path.join(projectDir, slnManifest);
          const slnContent = safeReadXmlFile(slnAbsPath);
          let slnHasTests = !anyCsprojExistsOnDisk;
          if (!slnHasTests && knownTestCsprojPaths.size > 0) {
            if (slnContent !== undefined) {
              const relSln =
                project.path === "."
                  ? slnManifest
                  : toPosixPath(path.posix.join(project.path, slnManifest));
              const memberRefs = parseSlnProjectReferences(relSln, slnContent);
              if (memberRefs.length > 0) {
                slnHasTests = memberRefs.some((member) =>
                  knownTestCsprojPaths.has(member.toLowerCase()),
                );
              }
            }
            if (!slnHasTests) {
              for (const testRel of knownTestCsprojPaths) {
                const testAbs = path.resolve(resolvedRoot, testRel);
                if (isWithinDir(testAbs, projectDir)) {
                  slnHasTests = true;
                  break;
                }
              }
            }
          }

          const cmd: RunnerCommand = {
            command: "dotnet",
            args: ["test", slnManifest, "--collect:XPlat Code Coverage"],
            cwd: projectDir,
            ecosystem: "dotnet",
            label: `dotnet test coverage (${project.name})`,
          };
          dotnetTier.set(cmd, slnHasTests ? 0 : 2);
          commands.push(cmd);
        }
        continue;
      }

      const csprojManifests = project.manifests.filter((m) => m.endsWith(".csproj"));
      for (const csprojManifest of csprojManifests) {
        const xml = safeReadXmlFile(path.join(projectDir, csprojManifest));
        if (!isDotNetTestCsproj(csprojManifest, xml)) {
          continue;
        }
        const csprojName = path.basename(csprojManifest, ".csproj");
        const cmd: RunnerCommand = {
          command: "dotnet",
          args: ["test", csprojManifest, "--collect:XPlat Code Coverage"],
          cwd: projectDir,
          ecosystem: "dotnet",
          label: `dotnet test coverage (${csprojName})`,
        };
        dotnetTier.set(cmd, 1);
        commands.push(cmd);
      }
      continue;
    }

    if (project.ecosystem === "flutter-dart") {
      if (project.isFlutter) {
        commands.push({
          command: "flutter",
          args: ["test", "--coverage"],
          cwd: projectDir,
          ecosystem: "flutter-dart",
          label: `flutter test coverage (${project.name})`,
        });
        commands.push({
          command: "flutter",
          args: ["analyze"],
          cwd: projectDir,
          ecosystem: "flutter-dart",
          label: `flutter analyze (${project.name})`,
        });
      } else {
        commands.push({
          command: "dart",
          args: ["test", "--coverage=coverage"],
          cwd: projectDir,
          ecosystem: "flutter-dart",
          label: `dart test coverage (${project.name})`,
        });
        commands.push({
          command: "dart",
          args: ["analyze"],
          cwd: projectDir,
          ecosystem: "flutter-dart",
          label: `dart analyze (${project.name})`,
        });
      }
    }
  }

  // Sort so `.sln` files covering test projects precede dedicated test `.csproj` projects,
  // which in turn precede test-less `.sln` files (when tests live outside the `.sln`).
  // Coverage test commands always sort ahead of static-check `analyze` commands.
  commands.sort((a, b) => {
    const aIsAnalyze = a.args[0] === "analyze";
    const bIsAnalyze = b.args[0] === "analyze";
    if (aIsAnalyze !== bIsAnalyze) {
      return aIsAnalyze ? 1 : -1;
    }
    const aTier = dotnetTier.get(a);
    const bTier = dotnetTier.get(b);
    if (aTier !== undefined && bTier !== undefined && aTier !== bTier) {
      return aTier - bTier;
    }
    if (aTier !== undefined && bTier === undefined) {
      return -1;
    }
    if (aTier === undefined && bTier !== undefined) {
      return 1;
    }
    const aDepth = path.relative(resolvedRoot, a.cwd).split(path.sep).filter(Boolean).length;
    const bDepth = path.relative(resolvedRoot, b.cwd).split(path.sep).filter(Boolean).length;
    if (aDepth !== bDepth) {
      return aDepth - bDepth;
    }
    return a.label.localeCompare(b.label);
  });

  return commands;
}

function canonicalizePath(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isTerminalStatus(status: RunStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function terminateChildProcess(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  if (process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ESRCH") {
        return;
      }
      // Fall back to direct child kill if group signalling fails.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Ignore ESRCH / already-exited errors.
  }
}

class LineAccumulator {
  private readonly decoder = new StringDecoder("utf8");
  private buffer = "";

  push(chunk: Buffer): string[] {
    this.buffer += this.decoder.write(chunk);
    const lines: string[] = [];
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex !== -1) {
      let line = this.buffer.slice(0, newlineIndex);
      if (line.endsWith("\r")) {
        line = line.slice(0, -1);
      }
      lines.push(line);
      this.buffer = this.buffer.slice(newlineIndex + 1);
      newlineIndex = this.buffer.indexOf("\n");
    }
    return lines;
  }

  flush(): string[] {
    this.buffer += this.decoder.end();
    if (this.buffer.length === 0) {
      return [];
    }
    const line = this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer;
    this.buffer = "";
    return [line];
  }
}

interface InternalRunRecord {
  runId: string;
  workspaceKey: string;
  workspacePath: string;
  ecosystem?: Ecosystem;
  mode: RunMode;
  command: string;
  args: string[];
  cwd: string;
  displayCommand: string;
  label: string;
  status: RunStatus;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  timedOut: boolean;
  cancelled: boolean;
  error?: string;
  events: RunLogEvent[];
  droppedEvents: number;
  listeners: Set<(event: RunLogEvent) => void>;
  child: ChildProcess | null;
  timeoutTimer?: NodeJS.Timeout;
  killGraceTimer?: NodeJS.Timeout;
  abortCleanup?: () => void;
  finishedPromise: Promise<RunSnapshot>;
  resolveFinished: (snapshot: RunSnapshot) => void;
  cancelRequested: boolean;
  finalized: boolean;
}

function toSnapshot(record: InternalRunRecord): RunSnapshot {
  return {
    runId: record.runId,
    workspacePath: record.workspacePath,
    ...(record.ecosystem !== undefined ? { ecosystem: record.ecosystem } : {}),
    mode: record.mode,
    command: record.command,
    args: [...record.args],
    cwd: record.cwd,
    displayCommand: record.displayCommand,
    label: record.label,
    status: record.status,
    startedAt: record.startedAt,
    ...(record.finishedAt !== undefined ? { finishedAt: record.finishedAt } : {}),
    ...(record.exitCode !== undefined ? { exitCode: record.exitCode } : {}),
    ...(record.signal !== undefined ? { signal: record.signal } : {}),
    timedOut: record.timedOut,
    cancelled: record.cancelled,
    ...(record.error !== undefined ? { error: record.error } : {}),
    eventCount: record.events.length,
    droppedEvents: record.droppedEvents,
  };
}

/**
 * Manages safe, parameterized child-process test/coverage runs with per-workspace
 * concurrency locking, timeouts, process-tree cancellation, and bounded event replay buffers.
 */
export class RunnerManager {
  private readonly defaultTimeoutMs: number;
  private readonly maxEventsPerRun: number;
  private readonly killGraceMs: number;
  private readonly maxStoredRuns: number;
  private readonly defaultOnRunCompleted?: (snapshot: RunSnapshot) => Promise<void> | void;

  private readonly runs = new Map<string, InternalRunRecord>();
  private readonly activeByWorkspace = new Map<string, string>();

  constructor(options: RunnerManagerOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.maxEventsPerRun = Math.max(1, options.maxEventsPerRun ?? DEFAULT_MAX_EVENTS_PER_RUN);
    this.killGraceMs = Math.max(50, options.killGraceMs ?? DEFAULT_KILL_GRACE_MS);
    this.maxStoredRuns = Math.max(1, options.maxStoredRuns ?? DEFAULT_MAX_STORED_RUNS);
    this.defaultOnRunCompleted = options.onRunCompleted;
  }

  /**
   * Starts a parameterized child process with `shell: false`. Throws {@link RunAlreadyActiveError}
   * if another run is already active for the same resolved workspace path.
   */
  startRun(options: StartRunOptions): RunSnapshot {
    if (typeof options.command !== "string" || options.command.trim().length === 0) {
      throw new UnsafeCommandError("Command executable must be a non-empty string.");
    }
    if (CONTROL_CHAR_PATTERN.test(options.command)) {
      throw new UnsafeCommandError("Command executable contains invalid control characters.");
    }
    for (const arg of options.args) {
      if (typeof arg !== "string" || arg.includes("\0")) {
        throw new UnsafeCommandError("Command arguments must be strings without null bytes.");
      }
    }

    const resolvedWorkspace = path.resolve(options.workspacePath);
    const workspaceKey = canonicalizePath(resolvedWorkspace);
    const existingActiveId = this.activeByWorkspace.get(workspaceKey);
    if (existingActiveId !== undefined) {
      throw new RunAlreadyActiveError(resolvedWorkspace, existingActiveId);
    }

    const cwd = path.resolve(options.cwd ?? resolvedWorkspace);
    let cwdStats: import("node:fs").Stats;
    try {
      cwdStats = statSync(cwd);
    } catch {
      throw new Error(`Working directory does not exist: ${cwd}`);
    }
    if (!cwdStats.isDirectory()) {
      throw new Error(`Working directory is not a directory: ${cwd}`);
    }

    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    const args = [...options.args];
    const displayCommand = formatCommandDisplay(options.command, args);
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`Invalid timeoutMs: ${timeoutMs}. Must be a positive finite number.`);
    }

    let resolveFinished!: (snapshot: RunSnapshot) => void;
    const finishedPromise = new Promise<RunSnapshot>((resolve) => {
      resolveFinished = resolve;
    });

    const record: InternalRunRecord = {
      runId,
      workspaceKey,
      workspacePath: resolvedWorkspace,
      ...(options.ecosystem !== undefined ? { ecosystem: options.ecosystem } : {}),
      mode: options.mode ?? "coverage",
      command: options.command,
      args,
      cwd,
      displayCommand,
      label: options.label ?? displayCommand,
      status: "running",
      startedAt,
      timedOut: false,
      cancelled: false,
      events: [],
      droppedEvents: 0,
      listeners: new Set(),
      child: null,
      finishedPromise,
      resolveFinished,
      cancelRequested: false,
      finalized: false,
    };

    this.runs.set(runId, record);
    this.activeByWorkspace.set(workspaceKey, runId);
    this.pruneOldRuns();

    this.emitEvent(record, {
      runId,
      type: "status",
      timestamp: startedAt,
      status: "running",
      message: `Started: ${displayCommand}`,
    });

    const stdoutAcc = new LineAccumulator();
    const stderrAcc = new LineAccumulator();
    const onRunCompleted = options.onRunCompleted ?? this.defaultOnRunCompleted;

    let spawnErrorMessage: string | undefined;
    let child: ChildProcess;

    try {
      child = spawn(options.command, args, {
        cwd,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        ...(options.env ? { env: options.env } : {}),
      });
    } catch (error) {
      spawnErrorMessage = error instanceof Error ? error.message : String(error);
      this.finalizeRecord(record, {
        status: "failed",
        exitCode: null,
        signal: null,
        error: `Failed to spawn command: ${spawnErrorMessage}`,
        eventType: "error",
        message: `Failed to spawn command: ${spawnErrorMessage}`,
      });
      return toSnapshot(record);
    }

    record.child = child;

    const triggerTermination = (reason: "cancel" | "timeout"): void => {
      if (record.finalized) {
        return;
      }
      if (reason === "cancel") {
        record.cancelled = true;
      } else {
        record.timedOut = true;
      }
      if (record.cancelRequested) {
        return;
      }
      record.cancelRequested = true;

      if (record.timeoutTimer) {
        clearTimeout(record.timeoutTimer);
        record.timeoutTimer = undefined;
      }

      terminateChildProcess(child, "SIGTERM");

      record.killGraceTimer = setTimeout(() => {
        if (!record.finalized) {
          terminateChildProcess(child, "SIGKILL");
        }
      }, this.killGraceMs);
      record.killGraceTimer.unref();
    };

    record.timeoutTimer = setTimeout(() => {
      triggerTermination("timeout");
    }, timeoutMs);
    record.timeoutTimer.unref();

    if (options.signal) {
      if (options.signal.aborted) {
        queueMicrotask(() => triggerTermination("cancel"));
      } else {
        const onAbort = (): void => triggerTermination("cancel");
        options.signal.addEventListener("abort", onAbort, { once: true });
        record.abortCleanup = () => options.signal?.removeEventListener("abort", onAbort);
      }
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      for (const line of stdoutAcc.push(chunk)) {
        this.emitEvent(record, {
          runId,
          type: "stdout",
          timestamp: new Date().toISOString(),
          line,
        });
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      for (const line of stderrAcc.push(chunk)) {
        this.emitEvent(record, {
          runId,
          type: "stderr",
          timestamp: new Date().toISOString(),
          line,
        });
      }
    });

    child.once("error", (error: Error) => {
      spawnErrorMessage = error.message;
      // Wait for 'close' only if process actually spawned; on ENOENT, 'close' may or may not fire.
      if (child.pid === undefined) {
        this.finalizeRecord(record, {
          status: "failed",
          exitCode: null,
          signal: null,
          error: `Failed to spawn command: ${spawnErrorMessage}`,
          eventType: "error",
          message: `Failed to spawn command: ${spawnErrorMessage}`,
        });
      }
    });

    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      void (async () => {
        for (const line of stdoutAcc.flush()) {
          this.emitEvent(record, {
            runId,
            type: "stdout",
            timestamp: new Date().toISOString(),
            line,
          });
        }
        for (const line of stderrAcc.flush()) {
          this.emitEvent(record, {
            runId,
            type: "stderr",
            timestamp: new Date().toISOString(),
            line,
          });
        }

        if (record.finalized) {
          return;
        }

        if (record.timedOut) {
          const message = `Run timed out after ${timeoutMs}ms.`;
          this.finalizeRecord(record, {
            status: "failed",
            exitCode: code,
            signal,
            error: message,
            eventType: "error",
            message,
          });
          return;
        }

        if (record.cancelled) {
          this.finalizeRecord(record, {
            status: "cancelled",
            exitCode: code,
            signal,
            eventType: "complete",
            message: "Run cancelled.",
          });
          return;
        }

        if (spawnErrorMessage !== undefined) {
          const message = `Failed to spawn command: ${spawnErrorMessage}`;
          this.finalizeRecord(record, {
            status: "failed",
            exitCode: code,
            signal,
            error: message,
            eventType: "error",
            message,
          });
          return;
        }

        if (code === 0) {
          // Clear timers before awaiting refresh hook.
          this.clearTimers(record);
          if (onRunCompleted) {
            try {
              const interimSnapshot = toSnapshot({
                ...record,
                exitCode: 0,
                signal,
              });
              await onRunCompleted(interimSnapshot);
            } catch (hookError) {
              const warning = hookError instanceof Error ? hookError.message : String(hookError);
              this.emitEvent(record, {
                runId,
                type: "stderr",
                timestamp: new Date().toISOString(),
                line: `Warning: post-run refresh failed: ${warning}`,
              });
            }
          }
          this.finalizeRecord(record, {
            status: "completed",
            exitCode: 0,
            signal,
            eventType: "complete",
            message: "Process exited with code 0.",
          });
          return;
        }

        const exitDesc =
          code !== null ? `code ${code}` : signal ? `signal ${signal}` : "unknown status";
        const message = `Process exited with ${exitDesc}.`;
        this.finalizeRecord(record, {
          status: "failed",
          exitCode: code,
          signal,
          error: message,
          eventType: "complete",
          message,
        });
      })();
    });

    return toSnapshot(record);
  }

  /**
   * Returns a snapshot of the run, or `undefined` if unknown.
   */
  getRun(runId: string): RunSnapshot | undefined {
    const record = this.runs.get(runId);
    return record ? toSnapshot(record) : undefined;
  }

  /**
   * Returns the active run snapshot for the given workspace path, if any.
   */
  getActiveRunForWorkspace(workspacePath: string): RunSnapshot | undefined {
    const key = canonicalizePath(workspacePath);
    const activeId = this.activeByWorkspace.get(key);
    if (!activeId) {
      return undefined;
    }
    const record = this.runs.get(activeId);
    return record ? toSnapshot(record) : undefined;
  }

  /**
   * Returns buffered events for a run. Throws {@link RunNotFoundError} if unknown.
   */
  getEvents(runId: string): RunLogEvent[] {
    const record = this.runs.get(runId);
    if (!record) {
      throw new RunNotFoundError(runId);
    }
    return [...record.events];
  }

  /**
   * Atomically snapshots buffered events and subscribes to live events for `runId`.
   * Returns `null` if `runId` does not exist.
   */
  subscribe(runId: string, listener: (event: RunLogEvent) => void): RunSubscription | null {
    const record = this.runs.get(runId);
    if (!record) {
      return null;
    }
    const events = [...record.events];
    const isTerminal = isTerminalStatus(record.status);
    if (!isTerminal) {
      record.listeners.add(listener);
    }
    return {
      events,
      isTerminal,
      unsubscribe: () => {
        record.listeners.delete(listener);
      },
    };
  }

  /**
   * Cancels an active run (SIGTERM to process group, SIGKILL after grace period) and waits for exit.
   * Returns `true` if cancellation was initiated, or `false` if unknown or already finished.
   */
  async cancelRun(runId: string): Promise<boolean> {
    const record = this.runs.get(runId);
    if (!record || record.finalized) {
      return false;
    }

    const child = record.child;
    record.cancelled = true;

    if (!record.cancelRequested) {
      record.cancelRequested = true;
      if (record.timeoutTimer) {
        clearTimeout(record.timeoutTimer);
        record.timeoutTimer = undefined;
      }
      if (child) {
        terminateChildProcess(child, "SIGTERM");
        record.killGraceTimer = setTimeout(() => {
          if (!record.finalized) {
            terminateChildProcess(child, "SIGKILL");
          }
        }, this.killGraceMs);
        record.killGraceTimer.unref();
      } else {
        this.finalizeRecord(record, {
          status: "cancelled",
          exitCode: null,
          signal: null,
          eventType: "complete",
          message: "Run cancelled.",
        });
      }
    }

    await record.finishedPromise;
    return true;
  }

  /**
   * Cancels all active runs and waits for all child processes to terminate.
   */
  async cancelAll(): Promise<void> {
    const activeIds = [...this.activeByWorkspace.values()];
    if (activeIds.length === 0) {
      return;
    }
    await Promise.all(activeIds.map((id) => this.cancelRun(id)));
  }

  /**
   * Resolves with the final {@link RunSnapshot} once the run reaches a terminal state.
   */
  waitForRun(runId: string): Promise<RunSnapshot> {
    const record = this.runs.get(runId);
    if (!record) {
      return Promise.reject(new RunNotFoundError(runId));
    }
    return record.finishedPromise;
  }

  private clearTimers(record: InternalRunRecord): void {
    if (record.timeoutTimer) {
      clearTimeout(record.timeoutTimer);
      record.timeoutTimer = undefined;
    }
    if (record.killGraceTimer) {
      clearTimeout(record.killGraceTimer);
      record.killGraceTimer = undefined;
    }
    if (record.abortCleanup) {
      record.abortCleanup();
      record.abortCleanup = undefined;
    }
  }

  private emitEvent(record: InternalRunRecord, event: RunLogEvent): void {
    if (record.events.length >= this.maxEventsPerRun) {
      record.events.shift();
      record.droppedEvents += 1;
    }
    record.events.push(event);

    for (const listener of record.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors from runner lifecycle.
      }
    }
  }

  private finalizeRecord(
    record: InternalRunRecord,
    outcome: {
      status: RunStatus;
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      error?: string;
      eventType: "complete" | "error";
      message: string;
    },
  ): void {
    if (record.finalized) {
      return;
    }
    record.finalized = true;
    this.clearTimers(record);

    record.status = outcome.status;
    record.exitCode = outcome.exitCode;
    record.signal = outcome.signal;
    record.finishedAt = new Date().toISOString();
    if (outcome.error !== undefined) {
      record.error = outcome.error;
    }

    if (this.activeByWorkspace.get(record.workspaceKey) === record.runId) {
      this.activeByWorkspace.delete(record.workspaceKey);
    }

    this.emitEvent(record, {
      runId: record.runId,
      type: outcome.eventType,
      timestamp: record.finishedAt,
      status: outcome.status,
      exitCode: outcome.exitCode,
      message: outcome.message,
    });

    record.listeners.clear();
    record.resolveFinished(toSnapshot(record));
  }

  private pruneOldRuns(): void {
    if (this.runs.size <= this.maxStoredRuns) {
      return;
    }
    for (const [id, record] of this.runs) {
      if (this.runs.size <= this.maxStoredRuns) {
        break;
      }
      if (record.finalized) {
        this.runs.delete(id);
      }
    }
  }
}
