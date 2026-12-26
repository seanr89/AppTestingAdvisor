import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BUFFER_BYTES = 50 * 1024 * 1024;

export type RoslynSymbolKind = "class" | "record" | "method" | "constructor" | "endpoint";
export type RoslynVisibility = "public" | "internal";
export type RoslynErrorPathKind = "catch" | "throw" | "guard";
export type RoslynBranchKind =
  "if" | "ternary" | "logical" | "nullish" | "switch" | "pattern" | "guard" | "catch";

export interface RoslynSymbol {
  name: string;
  fullName: string;
  declaringType: string;
  shortTypeName: string;
  kind: RoslynSymbolKind;
  visibility: RoslynVisibility;
  isExported: boolean;
  isEndpoint: boolean;
  isAutoPropertyDto?: boolean;
  route?: string;
  startLine: number;
  endLine: number;
  parameters: string[];
  cyclomaticComplexity: number;
}

export interface RoslynErrorPath {
  kind: RoslynErrorPathKind;
  exceptionType?: string;
  startLine: number;
  endLine: number;
  column: number;
  endColumn: number;
  symbolName?: string;
  symbolFullName?: string;
  description: string;
}

export interface RoslynBranchNode {
  kind: RoslynBranchKind;
  operator?: string;
  expression: string;
  line: number;
  endLine: number;
  column: number;
  endColumn: number;
  symbolName?: string;
  symbolFullName?: string;
  armCount?: number;
}

export interface RoslynFileAst {
  file: string;
  isAutoPropertyDto: boolean;
  symbols: RoslynSymbol[];
  errorPaths: RoslynErrorPath[];
  branches: RoslynBranchNode[];
}

export interface RoslynFileError {
  file: string;
  message: string;
}

export interface RoslynAnalyzeRequest {
  files: string[];
}

export interface RoslynAnalyzeResponse {
  version: string;
  elapsedMs: number;
  files: RoslynFileAst[];
  errors: RoslynFileError[];
}

export type RoslynRunner = (
  request: RoslynAnalyzeRequest,
  options?: RoslynBridgeOptions,
) => Promise<RoslynAnalyzeResponse>;

export interface RoslynBridgeOptions {
  /** Override path to compiled `DotNetAstAnalyzer.dll`. */
  analyzerDllPath?: string;
  /** Override path to `dotnet` binary (default: `"dotnet"`). */
  dotnetCommand?: string;
  /** Process execution timeout in milliseconds (default: `30_000`). */
  timeoutMs?: number;
  /** Maximum stdout/stderr buffer size in bytes (default: `50 MB`). */
  maxBufferBytes?: number;
  /** Attempt `dotnet build` once if the compiled analyzer DLL is not found (default: `false`). */
  autoBuild?: boolean;
  /** Optional injectable runner for unit testing. */
  runner?: RoslynRunner;
}

export type RoslynAvailabilityResult =
  | { available: true; dllPath: string; dotnetVersion: string }
  | { available: false; reason: string; dllPath?: string };

export class RoslynUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RoslynUnavailableError";
  }
}

const DEFAULT_TOOL_DIR = resolve(import.meta.dirname, "../../../tools/dotnet-ast-analyzer");
const DEFAULT_CSPROJ_PATH = resolve(DEFAULT_TOOL_DIR, "DotNetAstAnalyzer.csproj");

/**
 * Resolves the compiled `DotNetAstAnalyzer.dll` path, checking explicit overrides,
 * `ATA_DOTNET_AST_ANALYZER_DLL`, Release build, and Debug build in order.
 */
export function resolveDotNetAstAnalyzerDll(customPath?: string): string | null {
  const candidates: string[] = [];
  if (customPath) {
    candidates.push(resolve(customPath));
  }
  const envPath = process.env.ATA_DOTNET_AST_ANALYZER_DLL;
  if (envPath) {
    candidates.push(resolve(envPath));
  }
  candidates.push(
    resolve(DEFAULT_TOOL_DIR, "bin/Release/net9.0/DotNetAstAnalyzer.dll"),
    resolve(DEFAULT_TOOL_DIR, "bin/Debug/net9.0/DotNetAstAnalyzer.dll"),
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Checks whether both the `dotnet` runtime/SDK and compiled `DotNetAstAnalyzer.dll`
 * are available on the current machine.
 */
export async function checkDotNetAstAnalyzerAvailability(
  options: RoslynBridgeOptions = {},
): Promise<RoslynAvailabilityResult> {
  const dotnetCommand = options.dotnetCommand ?? "dotnet";
  let dotnetVersion = "";

  try {
    const { stdout } = await execFileAsync(dotnetCommand, ["--version"], {
      shell: false,
      timeout: Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 5_000),
    });
    dotnetVersion = stdout.trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      available: false,
      reason: `dotnet CLI is unavailable (${dotnetCommand}): ${message}`,
    };
  }

  const dllPath = resolveDotNetAstAnalyzerDll(options.analyzerDllPath);
  if (!dllPath) {
    return {
      available: false,
      reason:
        "Compiled DotNetAstAnalyzer.dll not found. Run `dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj`.",
    };
  }

  return { available: true, dllPath, dotnetVersion };
}

async function buildAnalyzerProject(
  dotnetCommand: string,
  timeoutMs: number,
): Promise<string | null> {
  if (!existsSync(DEFAULT_CSPROJ_PATH)) {
    return null;
  }

  await execFileAsync(dotnetCommand, ["build", DEFAULT_CSPROJ_PATH, "--nologo"], {
    shell: false,
    timeout: Math.max(timeoutMs, 60_000),
  });

  return resolveDotNetAstAnalyzerDll();
}

function invokeAnalyzerProcess(
  dotnetCommand: string,
  dllPath: string,
  request: RoslynAnalyzeRequest,
  timeoutMs: number,
  maxBufferBytes: number,
): Promise<RoslynAnalyzeResponse> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(dotnetCommand, [dllPath], {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const finishError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      rejectPromise(err);
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finishError(new Error(`DotNetAstAnalyzer timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxBufferBytes) {
        child.kill("SIGKILL");
        finishError(
          new Error(`DotNetAstAnalyzer stdout exceeded max buffer (${maxBufferBytes} bytes).`),
        );
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= maxBufferBytes) {
        stderrChunks.push(chunk);
      }
    });

    child.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        finishError(
          new RoslynUnavailableError(
            `dotnet executable not found (${dotnetCommand}): ${err.message}`,
          ),
        );
        return;
      }
      finishError(err);
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);

      const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();

      if (code !== 0) {
        rejectPromise(
          new Error(
            `DotNetAstAnalyzer exited with code ${String(code)}${stderr ? `: ${stderr}` : ""}`,
          ),
        );
        return;
      }

      if (stdout.length === 0) {
        rejectPromise(new Error("DotNetAstAnalyzer returned empty stdout."));
        return;
      }

      try {
        const parsed = JSON.parse(stdout) as RoslynAnalyzeResponse;
        resolvePromise(parsed);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        rejectPromise(new Error(`DotNetAstAnalyzer returned invalid JSON: ${message}`));
      }
    });

    child.stdin.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code;
      // Ignore EPIPE when the child exits early and reports its error via `close`.
      if (code !== "EPIPE") {
        finishError(err);
      }
    });

    child.stdin.end(JSON.stringify(request), "utf8");
  });
}

/**
 * Analyzes a batch of C# source files in a single `DotNetAstAnalyzer` invocation
 * (pure `CSharpSyntaxTree.ParseText`, zero MSBuild restore required).
 */
export async function analyzeCSharpFiles(
  files: readonly string[],
  options: RoslynBridgeOptions = {},
): Promise<RoslynAnalyzeResponse> {
  if (files.length === 0) {
    return { version: "1", elapsedMs: 0, files: [], errors: [] };
  }

  const normalizedFiles = files.map((file) => resolve(file));
  const request: RoslynAnalyzeRequest = { files: normalizedFiles };

  if (options.runner) {
    return options.runner(request, options);
  }

  const dotnetCommand = options.dotnetCommand ?? "dotnet";
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBufferBytes = options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES;

  let dllPath = resolveDotNetAstAnalyzerDll(options.analyzerDllPath);
  if (!dllPath && options.autoBuild) {
    dllPath = await buildAnalyzerProject(dotnetCommand, timeoutMs);
  }

  if (!dllPath) {
    throw new RoslynUnavailableError(
      "Compiled DotNetAstAnalyzer.dll not found. Run `dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj`.",
    );
  }

  return invokeAnalyzerProcess(dotnetCommand, dllPath, request, timeoutMs, maxBufferBytes);
}

/**
 * Gracefully attempts Roslyn batch analysis, returning `{ available: false, reason }`
 * when `dotnet` or the compiled analyzer DLL is missing rather than throwing.
 */
export async function tryAnalyzeCSharpFiles(
  files: readonly string[],
  options: RoslynBridgeOptions = {},
): Promise<
  | { available: true; response: RoslynAnalyzeResponse }
  | { available: false; reason: string; response: RoslynAnalyzeResponse }
> {
  try {
    const response = await analyzeCSharpFiles(files, options);
    return { available: true, response };
  } catch (error) {
    if (error instanceof RoslynUnavailableError) {
      return {
        available: false,
        reason: error.message,
        response: { version: "1", elapsedMs: 0, files: [], errors: [] },
      };
    }
    throw error;
  }
}
