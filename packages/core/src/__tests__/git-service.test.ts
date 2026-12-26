import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getGitChurn,
  getGitDiffLines,
  parseGitLogNameOnly,
  parseUnifiedDiffHunks,
} from "../git-service.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    shell: false,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "ATA Test",
      GIT_AUTHOR_EMAIL: "ata-test@example.com",
      GIT_COMMITTER_NAME: "ATA Test",
      GIT_COMMITTER_EMAIL: "ata-test@example.com",
      ...env,
    },
  });
}

function initRepo(dir: string): void {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.name", "ATA Test"]);
  runGit(dir, ["config", "user.email", "ata-test@example.com"]);
}

function writeAndCommit(
  dir: string,
  relPath: string,
  content: string,
  message: string,
  isoDate?: string,
): void {
  const fullPath = path.join(dir, relPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
  runGit(dir, ["add", relPath]);
  const env = isoDate ? { GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate } : undefined;
  runGit(dir, ["commit", "-m", message], env);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("parseGitLogNameOnly", () => {
  it("counts commits per POSIX file path and ignores blank lines", () => {
    const sample = [
      "",
      "src/a.ts",
      "src\\b.ts",
      "",
      "./src/a.ts",
      "src/c.ts",
      "",
      "src/a.ts",
      "",
    ].join("\n");

    const churn = parseGitLogNameOnly(sample);
    expect(churn.get("src/a.ts")).toBe(3);
    expect(churn.get("src/b.ts")).toBe(1);
    expect(churn.get("src/c.ts")).toBe(1);
    expect(churn.size).toBe(3);
  });

  it("strips subdirectory prefix and filters out sibling files", () => {
    const sample = [
      "packages/core/src/a.ts",
      "packages/shared/src/risk.ts",
      "packages/core/src/b.ts",
      "packages/core/src/a.ts",
    ].join("\n");

    const churn = parseGitLogNameOnly(sample, "packages/core/");
    expect(churn.get("src/a.ts")).toBe(2);
    expect(churn.get("src/b.ts")).toBe(1);
    expect(churn.has("packages/shared/src/risk.ts")).toBe(false);
    expect(churn.size).toBe(2);
  });

  it("returns an empty map for empty output", () => {
    expect(parseGitLogNameOnly("").size).toBe(0);
    expect(parseGitLogNameOnly("\n\n  \n").size).toBe(0);
  });
});

describe("parseUnifiedDiffHunks", () => {
  it("handles pure deletions (+c,0), single-line (+c), multi-line (+c,d), and deleted files", () => {
    const diff = [
      "diff --git a/src/sample.ts b/src/sample.ts",
      "index 1111111..2222222 100644",
      "--- a/src/sample.ts",
      "+++ b/src/sample.ts",
      "@@ -3,2 +2,0 @@ function old() {",
      "@@ -10 +10 @@ function single() {",
      "@@ -20,2 +22,3 @@ function multi() {",
      "@@ -10 +10 @@ duplicate line check",
      "diff --git a/src/deleted.ts b/src/deleted.ts",
      "deleted file mode 100644",
      "--- a/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1,5 +0,0 @@",
      "diff --git a/src/delete-only.ts b/src/delete-only.ts",
      "index 3333333..4444444 100644",
      "--- a/src/delete-only.ts",
      "+++ b/src/delete-only.ts",
      "@@ -5,3 +4,0 @@",
    ].join("\n");

    const parsed = parseUnifiedDiffHunks(diff);
    expect(parsed.get("src/sample.ts")).toEqual([10, 22, 23, 24]);
    expect(parsed.has("src/deleted.ts")).toBe(false);
    expect(parsed.has("src/delete-only.ts")).toBe(false);
  });

  it("strips subdirectory prefix when parsing monorepo diffs", () => {
    const diff = [
      "diff --git a/apps/api/src/orders.ts b/apps/api/src/orders.ts",
      "--- a/apps/api/src/orders.ts",
      "+++ b/apps/api/src/orders.ts",
      "@@ -1 +1,2 @@",
      "diff --git a/apps/web/src/App.tsx b/apps/web/src/App.tsx",
      "--- a/apps/web/src/App.tsx",
      "+++ b/apps/web/src/App.tsx",
      "@@ -4 +4 @@",
    ].join("\n");

    const parsed = parseUnifiedDiffHunks(diff, "apps/api/");
    expect(parsed.get("src/orders.ts")).toEqual([1, 2]);
    expect(parsed.has("apps/web/src/App.tsx")).toBe(false);
  });
});

describe("getGitChurn", () => {
  it("counts commits inside the 90-day window and ignores older commits", async () => {
    const repo = makeTempDir("ata-git-churn-");
    initRepo(repo);

    const oldDate = new Date(Date.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
    const recentDate1 = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const recentDate2 = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();

    writeAndCommit(repo, "src/legacy.ts", "export const legacy = 1;\n", "old legacy", oldDate);
    writeAndCommit(repo, "src/hot.ts", "export const hot = 1;\n", "old hot", oldDate);
    writeAndCommit(repo, "src/hot.ts", "export const hot = 2;\n", "recent hot 1", recentDate1);
    writeAndCommit(repo, "src/hot.ts", "export const hot = 3;\n", "recent hot 2", recentDate2);
    writeAndCommit(repo, "src/warm.ts", "export const warm = 1;\n", "recent warm", recentDate1);

    const churn = await getGitChurn(repo, { days: 90 });
    expect(churn.get("src/hot.ts")).toBe(2);
    expect(churn.get("src/warm.ts")).toBe(1);
    expect(churn.has("src/legacy.ts")).toBe(false);

    const allChurn = await getGitChurn(repo, { days: 365 });
    expect(allChurn.get("src/hot.ts")).toBe(3);
    expect(allChurn.get("src/legacy.ts")).toBe(1);
  });

  it("returns workspace-relative paths when called inside a repo subdirectory", async () => {
    const repo = makeTempDir("ata-git-subdir-");
    initRepo(repo);

    const recentDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();
    writeAndCommit(repo, "apps/service/src/a.ts", "export const a = 1;\n", "add a", recentDate);
    writeAndCommit(repo, "apps/other/src/b.ts", "export const b = 1;\n", "add b", recentDate);

    const churn = await getGitChurn(path.join(repo, "apps/service"));
    expect(churn.get("src/a.ts")).toBe(1);
    expect(churn.has("apps/other/src/b.ts")).toBe(false);
    expect(churn.size).toBe(1);
  });

  it("gracefully returns an empty map for non-git directories and empty repos", async () => {
    const nonGit = makeTempDir("ata-non-git-");
    expect((await getGitChurn(nonGit)).size).toBe(0);

    const emptyRepo = makeTempDir("ata-empty-git-");
    initRepo(emptyRepo);
    expect((await getGitChurn(emptyRepo)).size).toBe(0);
  });
});

describe("getGitDiffLines", () => {
  it("maps staged, unstaged, and optional untracked working-tree changes against HEAD", async () => {
    const repo = makeTempDir("ata-git-wt-diff-");
    initRepo(repo);

    writeAndCommit(
      repo,
      "src/app.ts",
      ["line 1", "line 2", "line 3", "line 4", "line 5", ""].join("\n"),
      "initial",
    );
    writeAndCommit(
      repo,
      "src/staged.ts",
      ["const a = 1;", "const b = 2;", ""].join("\n"),
      "add staged target",
    );

    // Unstaged edit: modify line 2 and append line 6.
    writeFileSync(
      path.join(repo, "src/app.ts"),
      ["line 1", "line 2 changed", "line 3", "line 4", "line 5", "line 6 added", ""].join("\n"),
      "utf8",
    );

    // Staged edit: modify line 2.
    writeFileSync(
      path.join(repo, "src/staged.ts"),
      ["const a = 1;", "const b = 99;", ""].join("\n"),
      "utf8",
    );
    runGit(repo, ["add", "src/staged.ts"]);

    // Untracked file (3 lines).
    writeFileSync(
      path.join(repo, "src/new-file.ts"),
      ["export const x = 1;", "export const y = 2;", "export const z = 3;", ""].join("\n"),
      "utf8",
    );

    const withUntracked = await getGitDiffLines(repo);
    expect(withUntracked.get("src/app.ts")).toEqual([2, 6]);
    expect(withUntracked.get("src/staged.ts")).toEqual([2]);
    expect(withUntracked.get("src/new-file.ts")).toEqual([1, 2, 3]);

    const withoutUntracked = await getGitDiffLines(repo, { includeUntracked: false });
    expect(withoutUntracked.get("src/app.ts")).toEqual([2, 6]);
    expect(withoutUntracked.get("src/staged.ts")).toEqual([2]);
    expect(withoutUntracked.has("src/new-file.ts")).toBe(false);
  });

  it("maps feature-branch diffs against baseRef using merge-base", async () => {
    const repo = makeTempDir("ata-git-branch-diff-");
    initRepo(repo);

    writeAndCommit(
      repo,
      "src/calc.ts",
      ["export function add(a: number, b: number) {", "  return a + b;", "}", ""].join("\n"),
      "base commit",
    );

    runGit(repo, ["checkout", "-b", "feature/sub"]);
    writeAndCommit(
      repo,
      "src/calc.ts",
      [
        "export function add(a: number, b: number) {",
        "  return a + b;",
        "}",
        "export function sub(a: number, b: number) {",
        "  return a - b;",
        "}",
        "",
      ].join("\n"),
      "add sub",
    );

    // Advance main after branching to ensure merge-base diff ignores unrelated main commits.
    runGit(repo, ["checkout", "main"]);
    writeAndCommit(repo, "src/unrelated.ts", "export const u = 1;\n", "main moves ahead");

    runGit(repo, ["checkout", "feature/sub"]);
    const diff = await getGitDiffLines(repo, { baseRef: "main" });
    expect(diff.get("src/calc.ts")).toEqual([4, 5, 6]);
    expect(diff.has("src/unrelated.ts")).toBe(false);
  });

  it("gracefully handles non-git directories, invalid refs, and option-like refs", async () => {
    const nonGit = makeTempDir("ata-diff-non-git-");
    expect((await getGitDiffLines(nonGit)).size).toBe(0);

    const repo = makeTempDir("ata-diff-bad-ref-");
    initRepo(repo);
    writeAndCommit(repo, "src/a.ts", "export const a = 1;\n", "init");

    expect((await getGitDiffLines(repo, { baseRef: "nonexistent-branch" })).size).toBe(0);
    expect((await getGitDiffLines(repo, { baseRef: "--output=/tmp/should-not-exist" })).size).toBe(
      0,
    );
    expect((await getGitDiffLines(repo, { baseRef: "main..HEAD" })).size).toBe(0);
  });

  it("handles staged changes in a repo with no commits yet (unborn HEAD)", async () => {
    const repo = makeTempDir("ata-diff-unborn-");
    initRepo(repo);

    mkdirSync(path.join(repo, "src"), { recursive: true });
    writeFileSync(
      path.join(repo, "src/init.ts"),
      "export const a = 1;\nexport const b = 2;\n",
      "utf8",
    );
    runGit(repo, ["add", "src/init.ts"]);

    const diff = await getGitDiffLines(repo, { includeUntracked: false });
    expect(diff.get("src/init.ts")).toEqual([1, 2]);
  });
});
