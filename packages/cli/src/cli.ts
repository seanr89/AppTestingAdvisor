#!/usr/bin/env node
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LOOPBACK_HOST, type ServerInstance, startServer } from "@ata/server";
import { runScan, type ScanResult } from "./scan.js";

export interface ParsedCliArgs {
  workspacePath?: string;
  port: number;
  reportPaths: string[];
  openBrowser: boolean;
  help: boolean;
}

export interface RunCliOptions {
  /** Override stdout writer (useful in tests). */
  stdout?: (line: string) => void;
  /** Override browser opener (useful in tests). */
  openUrl?: (url: string) => void;
  /** Override recent-workspaces store path (useful in tests). */
  storePath?: string;
  /** Override static UI dist directory. */
  staticDir?: string;
  /** Register SIGINT/SIGTERM handlers (default: true). */
  registerSignalHandlers?: boolean;
}

export interface RunningCli {
  args?: ParsedCliArgs;
  scan?: ScanResult;
  server?: ServerInstance;
  exitCode?: 0 | 1;
  cleanup: () => Promise<void>;
}

export const DEFAULT_PORT = 4173;

export function formatHelpText(): string {
  return [
    "AppTestingAdvisor (ata) — Local coverage & blind-spot review workbench",
    "",
    "Usage:",
    "  ata [repo-path] [options]",
    "  ata scan [repo-path] [--diff] [--base <ref>] [--report <path>...] --format json|markdown [--fail-on-high-risk]",
    "",
    "GUI Launcher Options:",
    "  -p, --port <number>    Port to bind on 127.0.0.1 (default: 4173; 0 for ephemeral)",
    "  -r, --report <path>    Coverage report file, directory, or dir/* glob (repeatable)",
    "      --no-open          Do not automatically open the browser",
    "  -h, --help             Show this help message",
    "",
    "Run `ata scan --help` for headless CLI options.",
    "",
  ].join("\n");
}

/**
 * Parses CLI arguments using Node's built-in `node:util` `parseArgs`.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      port: { type: "string", short: "p" },
      report: { type: "string", short: "r", multiple: true },
      "no-open": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  if (positionals.length > 1) {
    throw new Error(
      `Expected at most one [repo-path] positional argument, got ${positionals.length}.`,
    );
  }

  let port = DEFAULT_PORT;
  if (values.port !== undefined) {
    const parsedPort = Number.parseInt(values.port, 10);
    if (
      !/^\d+$/.test(values.port.trim()) ||
      !Number.isInteger(parsedPort) ||
      parsedPort < 0 ||
      parsedPort > 65535
    ) {
      throw new Error(
        `Invalid --port value "${values.port}". Expected an integer between 0 and 65535.`,
      );
    }
    port = parsedPort;
  }

  const workspacePath = positionals[0] ? path.resolve(positionals[0]) : undefined;
  const reportPaths = values.report ? values.report.map((r) => r.trim()).filter(Boolean) : [];

  return {
    ...(workspacePath ? { workspacePath } : {}),
    port,
    reportPaths,
    openBrowser: !values["no-open"],
    help: Boolean(values.help),
  };
}

/**
 * Opens a URL in the user's default browser using parameterized `spawn(..., { shell: false })`.
 */
export function openBrowserUrl(url: string): void {
  let command: string;
  let args: string[];

  if (process.platform === "darwin") {
    command = "open";
    args = [url];
  } else if (process.platform === "win32") {
    command = "rundll32";
    args = ["url.dll,FileProtocolHandler", url];
  } else {
    command = "xdg-open";
    args = [url];
  }

  try {
    const child = spawn(command, args, {
      shell: false,
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      // Ignore browser-launch failures in headless environments.
    });
    child.unref();
  } catch {
    // Ignore browser-launch failures in headless environments.
  }
}

/**
 * Runs the `ata` CLI launcher.
 */
export async function runCli(
  argv: readonly string[],
  options: RunCliOptions = {},
): Promise<RunningCli> {
  const writeLine = options.stdout ?? ((line: string) => console.log(line));
  const openUrl = options.openUrl ?? openBrowserUrl;
  const registerSignalHandlers = options.registerSignalHandlers ?? true;

  if (argv[0] === "scan") {
    const scan = await runScan(argv.slice(1), {
      stdout: (output) => {
        if (options.stdout) {
          options.stdout(output);
        } else {
          process.stdout.write(output);
        }
      },
    });
    return {
      scan,
      exitCode: scan.exitCode,
      cleanup: async () => {},
    };
  }

  const args = parseCliArgs(argv);
  if (args.help) {
    writeLine(formatHelpText());
    return {
      args,
      cleanup: async () => {},
    };
  }

  const envToken = process.env.ATA_SESSION_TOKEN?.trim();
  const envAllowedOrigins = process.env.ATA_ALLOWED_ORIGINS?.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  const server = await startServer({
    host: LOOPBACK_HOST,
    port: args.port,
    ...(args.workspacePath ? { workspacePath: args.workspacePath } : {}),
    ...(args.reportPaths.length > 0 ? { reportPaths: args.reportPaths } : {}),
    ...(options.storePath ? { storePath: options.storePath } : {}),
    ...(options.staticDir ? { staticDir: options.staticDir } : {}),
    ...(envToken ? { token: envToken } : {}),
    ...(envAllowedOrigins && envAllowedOrigins.length > 0
      ? { allowedOrigins: envAllowedOrigins }
      : {}),
  });

  writeLine(`AppTestingAdvisor listening on ${server.bootstrapUrl}`);
  if (args.workspacePath) {
    writeLine(`Active workspace: ${args.workspacePath}`);
  }

  if (args.openBrowser) {
    openUrl(server.bootstrapUrl);
  }

  let closed = false;
  let onSignal: (() => void) | undefined;

  const cleanup = async (): Promise<void> => {
    if (onSignal) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      onSignal = undefined;
    }
    if (closed) {
      return;
    }
    closed = true;
    await server.close();
  };

  if (registerSignalHandlers) {
    onSignal = () => {
      void cleanup().then(() => {
        process.exitCode = 0;
      });
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  }

  return {
    args,
    server,
    cleanup,
  };
}

function isExecutedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  runCli(process.argv.slice(2))
    .then((running) => {
      if (running.exitCode !== undefined && running.exitCode !== 0) {
        process.exitCode = running.exitCode;
      }
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`ata error: ${message}`);
      process.exitCode = 1;
    });
}
