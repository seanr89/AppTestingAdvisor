import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

const DEFAULT_CHURN_DAYS = 90;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_UNTRACKED_FILE_BYTES = 2 * 1024 * 1024;

export interface GitChurnOptions {
  /** Number of days back to inspect commit history (default: 90). */
  days?: number;
  /** Command timeout in milliseconds (default: 15000). */
  timeoutMs?: number;
}

export interface GitDiffOptions {
  /**
   * Optional Git ref (e.g. `main`, `origin/main`) to diff the current branch against
   * using merge-base comparison (`<baseRef>...HEAD`). When omitted, diffs staged and
   * unstaged working-tree changes against `HEAD`.
   */
  baseRef?: string;
  /**
   * When diffing the working tree (no `baseRef`), include untracked non-ignored files
   * with all their 1-indexed lines marked as changed (default: true).
   */
  includeUntracked?: boolean;
  /** Command timeout in milliseconds (default: 15000). */
  timeoutMs?: number;
}

interface GitExecResult {
  stdout: string;
  stderr: string;
}

function execGit(
  cwd: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<GitExecResult | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-c", "core.quotepath=false", ...args],
      {
        cwd,
        shell: false,
        timeout: timeoutMs,
        maxBuffer: DEFAULT_MAX_BUFFER_BYTES,
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: "0",
          GIT_OPTIONAL_LOCKS: "0",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

function normalizePosixRelative(rawPath: string): string {
  const normalized = rawPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return normalized;
}

function stripRepoPrefix(repoRelativePath: string, prefixToStrip: string): string | null {
  const cleanPath = normalizePosixRelative(repoRelativePath);
  if (cleanPath.length === 0) {
    return null;
  }

  const cleanPrefix = normalizePosixRelative(prefixToStrip);
  if (cleanPrefix.length === 0) {
    return cleanPath;
  }

  const prefixWithSlash = `${cleanPrefix}/`;
  if (!cleanPath.startsWith(prefixWithSlash)) {
    return null;
  }

  const stripped = cleanPath.slice(prefixWithSlash.length);
  return stripped.length > 0 ? stripped : null;
}

function isSafeGitRef(ref: string): boolean {
  if (ref.length === 0 || ref.startsWith("-")) {
    return false;
  }
  if (/\s/.test(ref) || ref.includes("\0") || ref.includes("..")) {
    return false;
  }
  return true;
}

function parseDiffHeaderPath(line: string): string | null {
  // Expected: `+++ b/<path>` (optionally followed by `\t<timestamp>`) or `+++ /dev/null`.
  const withoutPrefix = line.slice(4).split("\t", 1)[0]?.trim() ?? "";
  if (withoutPrefix.length === 0 || withoutPrefix === "/dev/null") {
    return null;
  }
  if (withoutPrefix.startsWith("b/")) {
    return withoutPrefix.slice(2);
  }
  return withoutPrefix;
}

function countTextLines(content: string): number {
  if (content.length === 0 || content.includes("\0")) {
    return 0;
  }
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  // Ignore trailing empty element produced by a final newline.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.length;
}

/**
 * Pure parser for `git log --name-only --pretty=format:` output.
 * Counts occurrences of each POSIX relative file path across commits.
 * When `prefixToStrip` is provided (from `git rev-parse --show-prefix`), only paths
 * beneath that subdirectory are returned with the prefix removed.
 */
export function parseGitLogNameOnly(stdout: string, prefixToStrip = ""): Map<string, number> {
  const counts = new Map<string, number>();
  if (stdout.length === 0) {
    return counts;
  }

  const lines = stdout.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const relPath = stripRepoPrefix(trimmed, prefixToStrip);
    if (relPath === null) {
      continue;
    }

    counts.set(relPath, (counts.get(relPath) ?? 0) + 1);
  }

  return counts;
}

/**
 * Pure parser for unified diff output generated with `git diff -U0`.
 * Extracts sorted, unique 1-indexed added/modified line numbers per POSIX relative path.
 * Handles pure deletions (`+c,0`), single-line hunks (`+c`), and multi-line hunks (`+c,d`).
 */
export function parseUnifiedDiffHunks(diffText: string, prefixToStrip = ""): Map<string, number[]> {
  const lineSets = new Map<string, Set<number>>();
  if (diffText.length === 0) {
    return new Map<string, number[]>();
  }

  let currentFile: string | null = null;
  const hunkHeaderPattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

  const lines = diffText.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      currentFile = null;
      continue;
    }

    if (line.startsWith("+++ ")) {
      const headerPath = parseDiffHeaderPath(line);
      currentFile = headerPath === null ? null : stripRepoPrefix(headerPath, prefixToStrip);
      continue;
    }

    if (currentFile === null || !line.startsWith("@@ ")) {
      continue;
    }

    const match = hunkHeaderPattern.exec(line);
    if (!match) {
      continue;
    }

    const startLineRaw = match[1];
    if (startLineRaw === undefined) {
      continue;
    }
    const startLine = Number.parseInt(startLineRaw, 10);
    const count = match[2] === undefined ? 1 : Number.parseInt(match[2], 10);

    // Pure deletion (`+c,0`) or empty hunk adds no new/modified lines.
    if (!Number.isFinite(startLine) || !Number.isFinite(count) || startLine <= 0 || count <= 0) {
      continue;
    }

    let linesForFile = lineSets.get(currentFile);
    if (!linesForFile) {
      linesForFile = new Set<number>();
      lineSets.set(currentFile, linesForFile);
    }

    for (let offset = 0; offset < count; offset += 1) {
      linesForFile.add(startLine + offset);
    }
  }

  const result = new Map<string, number[]>();
  for (const [filePath, lineSet] of lineSets) {
    if (lineSet.size === 0) {
      continue;
    }
    const sorted = [...lineSet].sort((a, b) => a - b);
    result.set(filePath, sorted);
  }
  return result;
}

async function getRepoPrefix(workspaceRoot: string, timeoutMs: number): Promise<string | null> {
  const result = await execGit(workspaceRoot, ["rev-parse", "--show-prefix"], timeoutMs);
  if (result === null) {
    return null;
  }
  return normalizePosixRelative(result.stdout);
}

async function collectUntrackedFileLines(
  workspaceRoot: string,
  timeoutMs: number,
  target: Map<string, number[]>,
): Promise<void> {
  const untrackedResult = await execGit(
    workspaceRoot,
    ["ls-files", "--others", "--exclude-standard"],
    timeoutMs,
  );
  if (untrackedResult === null || untrackedResult.stdout.length === 0) {
    return;
  }

  const files = untrackedResult.stdout
    .split(/\r?\n/)
    .map((line) => normalizePosixRelative(line))
    .filter((line) => line.length > 0);

  await Promise.all(
    files.map(async (relPath) => {
      if (target.has(relPath)) {
        return;
      }

      const fullPath = path.join(workspaceRoot, relPath);
      try {
        const info = await stat(fullPath);
        if (!info.isFile() || info.size === 0 || info.size > MAX_UNTRACKED_FILE_BYTES) {
          return;
        }
        const content = await readFile(fullPath, "utf8");
        const lineCount = countTextLines(content);
        if (lineCount <= 0) {
          return;
        }
        const lineNumbers = Array.from({ length: lineCount }, (_, index) => index + 1);
        target.set(relPath, lineNumbers);
      } catch {
        // Ignore unreadable or removed untracked files.
      }
    }),
  );
}

/**
 * Computes per-file commit churn over the past `days` days (default: 90).
 * Returns a `Map` of POSIX workspace-relative paths to commit counts.
 * Gracefully returns an empty map when not inside a Git repo, when the repo has no
 * commits, or when the Git command fails/times out.
 */
export async function getGitChurn(
  workspaceRoot: string,
  options: GitChurnOptions = {},
): Promise<Map<string, number>> {
  const days = options.days ?? DEFAULT_CHURN_DAYS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (!Number.isFinite(days) || days <= 0) {
    return new Map<string, number>();
  }

  const prefix = await getRepoPrefix(workspaceRoot, timeoutMs);
  if (prefix === null) {
    return new Map<string, number>();
  }

  const wholeDays = Math.max(1, Math.floor(days));
  const result = await execGit(
    workspaceRoot,
    ["log", `--since=${wholeDays} days ago`, "--name-only", "--pretty=format:", "--", "."],
    timeoutMs,
  );
  if (result === null) {
    return new Map<string, number>();
  }

  return parseGitLogNameOnly(result.stdout, prefix);
}

/**
 * Maps added/modified 1-indexed line numbers from unified `git diff -U0` output.
 * - Without `baseRef`: diffs staged + unstaged working-tree changes against `HEAD`
 *   (falling back to `--cached` / unstaged diffs on repositories with no commits yet),
 *   and optionally maps untracked non-ignored files to all their line numbers.
 * - With `baseRef`: diffs the current branch against `<baseRef>` via merge-base
 *   (`<baseRef>...HEAD`).
 *
 * Returns a `Map` of POSIX workspace-relative paths to sorted, unique line numbers.
 * Gracefully returns an empty map outside Git repos or on command failure.
 */
export async function getGitDiffLines(
  workspaceRoot: string,
  options: GitDiffOptions = {},
): Promise<Map<string, number[]>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseRef = options.baseRef?.trim();
  const includeUntracked = options.includeUntracked ?? true;

  const prefix = await getRepoPrefix(workspaceRoot, timeoutMs);
  if (prefix === null) {
    return new Map<string, number[]>();
  }

  const commonArgs = ["-U0", "--no-color", "--no-ext-diff", "--no-textconv"];

  if (baseRef !== undefined && baseRef.length > 0) {
    if (!isSafeGitRef(baseRef)) {
      return new Map<string, number[]>();
    }

    const diffResult = await execGit(
      workspaceRoot,
      ["diff", ...commonArgs, `${baseRef}...HEAD`, "--", "."],
      timeoutMs,
    );
    if (diffResult === null) {
      return new Map<string, number[]>();
    }

    return parseUnifiedDiffHunks(diffResult.stdout, prefix);
  }

  const combined = new Map<string, Set<number>>();
  const mergeIntoCombined = (parsed: Map<string, number[]>): void => {
    for (const [filePath, lineNumbers] of parsed) {
      let set = combined.get(filePath);
      if (!set) {
        set = new Set<number>();
        combined.set(filePath, set);
      }
      for (const line of lineNumbers) {
        set.add(line);
      }
    }
  };

  const headDiff = await execGit(
    workspaceRoot,
    ["diff", ...commonArgs, "HEAD", "--", "."],
    timeoutMs,
  );
  if (headDiff !== null) {
    mergeIntoCombined(parseUnifiedDiffHunks(headDiff.stdout, prefix));
  } else {
    // Repository may have an unborn HEAD (no commits yet); inspect staged and unstaged diffs.
    const [stagedDiff, unstagedDiff] = await Promise.all([
      execGit(workspaceRoot, ["diff", ...commonArgs, "--cached", "--", "."], timeoutMs),
      execGit(workspaceRoot, ["diff", ...commonArgs, "--", "."], timeoutMs),
    ]);
    if (stagedDiff !== null) {
      mergeIntoCombined(parseUnifiedDiffHunks(stagedDiff.stdout, prefix));
    }
    if (unstagedDiff !== null) {
      mergeIntoCombined(parseUnifiedDiffHunks(unstagedDiff.stdout, prefix));
    }
  }

  const result = new Map<string, number[]>();
  for (const [filePath, lineSet] of combined) {
    if (lineSet.size === 0) {
      continue;
    }
    result.set(
      filePath,
      [...lineSet].sort((a, b) => a - b),
    );
  }

  if (includeUntracked) {
    await collectUntrackedFileLines(workspaceRoot, timeoutMs, result);
  }

  return result;
}
