import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkspaceStore } from "../workspace-store.js";

describe("WorkspaceStore", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-store-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("returns empty array when store file does not exist", () => {
    const store = new WorkspaceStore({
      storePath: path.join(tempDir, "nested", "workspaces.json"),
    });
    expect(store.list()).toEqual([]);
  });

  it("creates parent directory safely and persists recorded workspaces", () => {
    const storePath = path.join(tempDir, "deep", "dir", "workspaces.json");
    const store = new WorkspaceStore({ storePath });
    const repoPath = path.join(tempDir, "my-repo");

    const updated = store.record({
      path: repoPath,
      name: "my-repo",
      ecosystems: ["dotnet", "node-ts"],
      lastOpenedAt: "2026-01-01T10:00:00.000Z",
    });

    expect(updated).toHaveLength(1);
    expect(updated[0]).toEqual({
      path: path.resolve(repoPath),
      name: "my-repo",
      ecosystems: ["dotnet", "node-ts"],
      lastOpenedAt: "2026-01-01T10:00:00.000Z",
    });

    const raw = JSON.parse(readFileSync(storePath, "utf8")) as unknown[];
    expect(raw).toHaveLength(1);
    expect(store.list()).toEqual(updated);
  });

  it("deduplicates entries by resolved path and moves updated entry to front", () => {
    const store = new WorkspaceStore({ storePath: path.join(tempDir, "workspaces.json") });
    const repoA = path.join(tempDir, "repo-a");
    const repoB = path.join(tempDir, "repo-b");

    store.record({
      path: repoA,
      ecosystems: ["node-ts"],
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
    });
    store.record({
      path: repoB,
      ecosystems: ["dotnet"],
      lastOpenedAt: "2026-01-02T00:00:00.000Z",
    });
    const result = store.record({
      path: path.join(repoA, ".", "sub", ".."),
      ecosystems: ["node-ts", "dotnet"],
      lastOpenedAt: "2026-01-03T00:00:00.000Z",
    });

    expect(result).toHaveLength(2);
    expect(result[0]?.path).toBe(path.resolve(repoA));
    expect(result[0]?.ecosystems).toEqual(["dotnet", "node-ts"]);
    expect(result[1]?.path).toBe(path.resolve(repoB));
  });

  it("caps persisted entries to maxEntries", () => {
    const store = new WorkspaceStore({
      storePath: path.join(tempDir, "workspaces.json"),
      maxEntries: 3,
    });

    for (let i = 1; i <= 5; i += 1) {
      store.record({
        path: path.join(tempDir, `repo-${i}`),
        ecosystems: ["node-ts"],
        lastOpenedAt: `2026-01-0${i}T00:00:00.000Z`,
      });
    }

    const list = store.list();
    expect(list).toHaveLength(3);
    expect(list.map((w) => w.name)).toEqual(["repo-5", "repo-4", "repo-3"]);
  });

  it("handles corrupt JSON and malformed entries gracefully", () => {
    const storePath = path.join(tempDir, "workspaces.json");
    writeFileSync(storePath, "{not valid json!!!", "utf8");
    const store = new WorkspaceStore({ storePath });
    expect(store.list()).toEqual([]);

    mkdirSync(tempDir, { recursive: true });
    writeFileSync(
      storePath,
      JSON.stringify({
        workspaces: [
          null,
          { path: 123 },
          {
            path: path.join(tempDir, "valid"),
            name: "valid",
            lastOpenedAt: "2026-01-05T00:00:00.000Z",
            ecosystems: ["node-ts", "invalid-eco"],
          },
        ],
      }),
      "utf8",
    );

    expect(store.list()).toEqual([
      {
        path: path.resolve(path.join(tempDir, "valid")),
        name: "valid",
        lastOpenedAt: "2026-01-05T00:00:00.000Z",
        ecosystems: ["node-ts"],
      },
    ]);
  });

  it("removes a workspace entry by resolved path", () => {
    const store = new WorkspaceStore({ storePath: path.join(tempDir, "workspaces.json") });
    const repoA = path.join(tempDir, "repo-a");
    const repoB = path.join(tempDir, "repo-b");

    store.record({
      path: repoA,
      ecosystems: ["node-ts"],
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
    });
    store.record({
      path: repoB,
      ecosystems: ["dotnet"],
      lastOpenedAt: "2026-01-02T00:00:00.000Z",
    });

    const after = store.remove(path.join(repoA, "."));
    expect(after.map((w) => w.path)).toEqual([path.resolve(repoB)]);
  });
});
