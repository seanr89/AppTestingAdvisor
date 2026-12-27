import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";
import type { PickDirectoryRequest, PickDirectoryResponse } from "@ata/shared";

export interface PickerExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errorCode?: string;
}

export type PickerCommandRunner = (
  command: string,
  args: readonly string[],
  options?: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<PickerExecResult>;

export interface DirectoryPickerOptions {
  /** Override platform detection (useful in tests). */
  platform?: NodeJS.Platform;
  /** Override environment variables (useful in tests). */
  env?: NodeJS.ProcessEnv;
  /** Override command execution (useful in tests). */
  runner?: PickerCommandRunner;
  /** Timeout for the native dialog process (default: 5 minutes). */
  timeoutMs?: number;
}

const DEFAULT_DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

export const defaultPickerRunner: PickerCommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    execFile(
      command,
      [...args],
      {
        shell: false,
        encoding: "utf8",
        windowsHide: true,
        timeout: options?.timeoutMs ?? DEFAULT_DIALOG_TIMEOUT_MS,
        env: options?.env ?? process.env,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stdout: stdout ?? "", stderr: stderr ?? "" });
          return;
        }
        const errWithCode = error as NodeJS.ErrnoException & { code?: string | number };
        const exitCode = typeof errWithCode.code === "number" ? errWithCode.code : null;
        const errorCode = typeof errWithCode.code === "string" ? errWithCode.code : undefined;
        resolve({
          exitCode,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          ...(errorCode ? { errorCode } : {}),
        });
      },
    );
  });

/**
 * Validates and parses the JSON body for `POST /api/fs/pick-directory`.
 */
export function parsePickDirectoryBody(
  raw: unknown,
): { ok: true; value: PickDirectoryRequest } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: {} };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Invalid pick-directory request body: expected an object." };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.initialPath === undefined || obj.initialPath === null || obj.initialPath === "") {
    return { ok: true, value: {} };
  }
  if (typeof obj.initialPath !== "string") {
    return { ok: false, error: "Invalid 'initialPath': expected a string." };
  }
  if (obj.initialPath.includes("\0")) {
    return { ok: false, error: "Invalid 'initialPath': null bytes are not allowed." };
  }
  return { ok: true, value: { initialPath: obj.initialPath.trim() } };
}

function resolveExistingDirectory(candidate: string | undefined): string | undefined {
  if (!candidate || candidate.trim().length === 0 || candidate.includes("\0")) {
    return undefined;
  }
  const resolved = path.resolve(candidate);
  try {
    return statSync(resolved).isDirectory() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function stripTrailingSeparator(dirPath: string): string {
  const trimmed = dirPath.trim();
  if (trimmed.length <= 1) {
    return trimmed;
  }
  const root = path.parse(trimmed).root;
  if (trimmed === root) {
    return trimmed;
  }
  return trimmed.replace(/[\\/]+$/, "");
}

function isMacUserCancel(result: PickerExecResult): boolean {
  const combined = `${result.stderr}\n${result.stdout}`.toLowerCase();
  return combined.includes("user canceled") || combined.includes("(-128)");
}

async function pickDirectoryMac(
  initialDir: string | undefined,
  runner: PickerCommandRunner,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<PickDirectoryResponse> {
  const args = initialDir
    ? [
        "-e",
        "on run argv",
        "-e",
        'return POSIX path of (choose folder with prompt "Select Repository Folder" default location (POSIX file (item 1 of argv)))',
        "-e",
        "end run",
        "--",
        initialDir,
      ]
    : ["-e", 'return POSIX path of (choose folder with prompt "Select Repository Folder")'];

  const result = await runner("osascript", args, { timeoutMs, env });
  if (result.errorCode === "ENOENT") {
    return {
      cancelled: true,
      unavailable: true,
      reason: "macOS 'osascript' is unavailable on PATH.",
    };
  }
  if (result.exitCode === 0) {
    const selected = stripTrailingSeparator(result.stdout);
    if (selected.length > 0) {
      return { cancelled: false, path: selected };
    }
    return { cancelled: true };
  }
  if (isMacUserCancel(result)) {
    return { cancelled: true };
  }
  return {
    cancelled: true,
    unavailable: true,
    reason: result.stderr.trim() || "Unable to open the macOS folder picker dialog.",
  };
}

async function pickDirectoryWindows(
  initialDir: string | undefined,
  runner: PickerCommandRunner,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<PickDirectoryResponse> {
  const script = [
    "Add-Type -AssemblyName System.Windows.Forms;",
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog;",
    "$dialog.Description = 'Select Repository Folder';",
    "$dialog.ShowNewFolderButton = $false;",
    "if ($env:ATA_INITIAL_DIR -and (Test-Path -LiteralPath $env:ATA_INITIAL_DIR)) { $dialog.SelectedPath = $env:ATA_INITIAL_DIR }",
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }",
  ].join(" ");

  const childEnv: NodeJS.ProcessEnv = initialDir
    ? { ...env, ATA_INITIAL_DIR: initialDir }
    : { ...env };

  const result = await runner(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-STA", "-Command", script],
    { timeoutMs, env: childEnv },
  );

  if (result.errorCode === "ENOENT") {
    return {
      cancelled: true,
      unavailable: true,
      reason: "Windows PowerShell ('powershell.exe') is unavailable on PATH.",
    };
  }
  if (result.exitCode === 0) {
    const selected = stripTrailingSeparator(result.stdout);
    if (selected.length > 0) {
      return { cancelled: false, path: selected };
    }
    return { cancelled: true };
  }
  return {
    cancelled: true,
    unavailable: true,
    reason: result.stderr.trim() || "Unable to open the Windows folder picker dialog.",
  };
}

async function pickDirectoryLinux(
  initialDir: string | undefined,
  runner: PickerCommandRunner,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<PickDirectoryResponse> {
  const hasDisplay = Boolean(env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim());
  if (!hasDisplay) {
    return {
      cancelled: true,
      unavailable: true,
      reason:
        "No graphical display detected (DISPLAY/WAYLAND_DISPLAY is unset). Use the built-in directory browser or enter a path.",
    };
  }

  const zenityArgs = [
    "--file-selection",
    "--directory",
    "--title=Select Repository Folder",
    ...(initialDir ? [`--filename=${initialDir}${path.sep}`] : []),
  ];
  const zenityResult = await runner("zenity", zenityArgs, { timeoutMs, env });
  if (zenityResult.errorCode !== "ENOENT") {
    if (zenityResult.exitCode === 0) {
      const selected = stripTrailingSeparator(zenityResult.stdout);
      return selected.length > 0 ? { cancelled: false, path: selected } : { cancelled: true };
    }
    if (zenityResult.exitCode === 1) {
      return { cancelled: true };
    }
    return {
      cancelled: true,
      unavailable: true,
      reason: zenityResult.stderr.trim() || "Unable to open the 'zenity' folder picker dialog.",
    };
  }

  const kdialogArgs = ["--getexistingdirectory", initialDir ?? "."];
  const kdialogResult = await runner("kdialog", kdialogArgs, { timeoutMs, env });
  if (kdialogResult.errorCode !== "ENOENT") {
    if (kdialogResult.exitCode === 0) {
      const selected = stripTrailingSeparator(kdialogResult.stdout);
      return selected.length > 0 ? { cancelled: false, path: selected } : { cancelled: true };
    }
    if (kdialogResult.exitCode === 1) {
      return { cancelled: true };
    }
    return {
      cancelled: true,
      unavailable: true,
      reason: kdialogResult.stderr.trim() || "Unable to open the 'kdialog' folder picker dialog.",
    };
  }

  return {
    cancelled: true,
    unavailable: true,
    reason:
      "Native folder picker requires 'zenity' or 'kdialog' on Linux. Use the built-in directory browser or enter a path.",
  };
}

/**
 * Opens the native OS folder picker dialog using `execFile` with `{ shell: false }`.
 * Returns `{ cancelled: true, unavailable: true, reason }` cleanly on headless or unsupported systems.
 */
export async function pickNativeDirectory(
  request: PickDirectoryRequest = {},
  options: DirectoryPickerOptions = {},
): Promise<PickDirectoryResponse> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runner = options.runner ?? defaultPickerRunner;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DIALOG_TIMEOUT_MS;
  const initialDir = resolveExistingDirectory(request.initialPath);

  if (platform === "darwin") {
    return pickDirectoryMac(initialDir, runner, timeoutMs, env);
  }
  if (platform === "win32") {
    return pickDirectoryWindows(initialDir, runner, timeoutMs, env);
  }
  return pickDirectoryLinux(initialDir, runner, timeoutMs, env);
}
