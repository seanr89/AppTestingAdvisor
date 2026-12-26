import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Ecosystem, EcosystemSchema, type RecentWorkspace } from "@ata/shared";

export const DEFAULT_MAX_RECENT_WORKSPACES = 20;

export function getDefaultWorkspaceStorePath(): string {
  return path.join(os.homedir(), ".app-testing-advisor", "workspaces.json");
}

export interface WorkspaceStoreOptions {
  /** Override path to `workspaces.json` (primarily for unit tests). */
  storePath?: string;
  /** Maximum number of recent workspaces retained (default: 20). */
  maxEntries?: number;
}

export interface RecordWorkspaceInput {
  path: string;
  name?: string;
  ecosystems: readonly Ecosystem[];
  lastOpenedAt?: string;
}

function normalizeEntry(raw: unknown): RecentWorkspace | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const candidate = raw as Record<string, unknown>;
  if (
    typeof candidate.path !== "string" ||
    candidate.path.trim().length === 0 ||
    typeof candidate.name !== "string" ||
    candidate.name.trim().length === 0 ||
    typeof candidate.lastOpenedAt !== "string" ||
    candidate.lastOpenedAt.trim().length === 0 ||
    !Array.isArray(candidate.ecosystems)
  ) {
    return null;
  }

  const ecosystems: Ecosystem[] = [];
  for (const item of candidate.ecosystems) {
    const parsed = EcosystemSchema.safeParse(item);
    if (parsed.success && !ecosystems.includes(parsed.data)) {
      ecosystems.push(parsed.data);
    }
  }
  ecosystems.sort();

  return {
    path: path.resolve(candidate.path),
    name: candidate.name.trim(),
    lastOpenedAt: candidate.lastOpenedAt,
    ecosystems,
  };
}

/**
 * Persistent recent-workspaces registry stored at `~/.app-testing-advisor/workspaces.json`.
 * Gracefully handles missing or corrupt JSON files, deduplicates by resolved path,
 * and caps the list length.
 */
export class WorkspaceStore {
  public readonly storePath: string;
  private readonly maxEntries: number;

  constructor(options: WorkspaceStoreOptions = {}) {
    this.storePath = options.storePath
      ? path.resolve(options.storePath)
      : getDefaultWorkspaceStorePath();
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_RECENT_WORKSPACES);
  }

  /**
   * Returns all valid persisted recent workspaces, ordered most-recently-opened first.
   */
  list(): RecentWorkspace[] {
    let rawText: string;
    try {
      rawText = readFileSync(this.storePath, "utf8");
    } catch {
      return [];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return [];
    }

    const rawItems: unknown[] = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" &&
          parsed !== null &&
          "workspaces" in parsed &&
          Array.isArray((parsed as { workspaces: unknown }).workspaces)
        ? (parsed as { workspaces: unknown[] }).workspaces
        : [];

    const seen = new Set<string>();
    const entries: RecentWorkspace[] = [];
    for (const item of rawItems) {
      const normalized = normalizeEntry(item);
      if (normalized === null || seen.has(normalized.path)) {
        continue;
      }
      seen.add(normalized.path);
      entries.push(normalized);
    }

    entries.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
    return entries.slice(0, this.maxEntries);
  }

  /**
   * Records (or updates) a workspace entry at the top of the recent list, deduplicating
   * by resolved absolute path and persisting atomically to disk.
   */
  record(input: RecordWorkspaceInput): RecentWorkspace[] {
    const resolvedPath = path.resolve(input.path);
    const ecosystems: Ecosystem[] = [...new Set(input.ecosystems)].sort();
    const entry: RecentWorkspace = {
      path: resolvedPath,
      name: input.name?.trim() || path.basename(resolvedPath) || resolvedPath,
      lastOpenedAt: input.lastOpenedAt ?? new Date().toISOString(),
      ecosystems,
    };

    const existing = this.list().filter((item) => item.path !== resolvedPath);
    const next = [entry, ...existing].slice(0, this.maxEntries);
    this.persist(next);
    return next;
  }

  /**
   * Removes a workspace entry by resolved path if present.
   */
  remove(workspacePath: string): RecentWorkspace[] {
    const resolvedPath = path.resolve(workspacePath);
    const next = this.list().filter((item) => item.path !== resolvedPath);
    this.persist(next);
    return next;
  }

  private persist(entries: readonly RecentWorkspace[]): void {
    const dir = path.dirname(this.storePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });

    const serialized = `${JSON.stringify(entries, null, 2)}\n`;
    const tempPath = `${this.storePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tempPath, serialized, { encoding: "utf8", mode: 0o600 });
      renameSync(tempPath, this.storePath);
    } catch (error) {
      try {
        unlinkSync(tempPath);
      } catch {
        // Ignore cleanup failure if temp file was never created.
      }
      throw error;
    }
  }
}
