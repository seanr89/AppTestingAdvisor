import path from "node:path";
import type { PathMapping } from "@ata/shared";
import { hasTestDirectorySegment, isTestDirectorySegment } from "./project-layout.js";

/**
 * Normalizes a coverage report path or file URL to a clean POSIX path:
 * - strips `file://` URL prefixes (including `file://localhost` and `file:///C:/...`)
 * - decodes URI-encoded characters from `file://` URLs
 * - converts Windows backslashes (`\`) to `/`
 * - collapses redundant slashes (preserving drive letters like `C:/`)
 * - removes `.` segments, leading `./`, and resolves `..` segments cleanly
 */
export function normalizeCoveragePath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (cleaned.length === 0) {
    return "";
  }

  if (/^file:\/\//i.test(cleaned)) {
    cleaned = cleaned.replace(/^file:\/\/(?:localhost)?/i, "");
    try {
      cleaned = decodeURIComponent(cleaned);
    } catch {
      // Keep raw string if URI decoding fails on a malformed escape.
    }
    // Windows file URLs produce `/C:/repo/...`; drop the leading slash before the drive letter.
    if (/^\/[A-Za-z]:\//.test(cleaned)) {
      cleaned = cleaned.slice(1);
    }
  }

  cleaned = cleaned.replace(/\\/g, "/");

  const hasLeadingSlash = cleaned.startsWith("/");
  const driveMatch = /^([A-Za-z]:)\//.exec(cleaned);
  const drivePrefix = driveMatch?.[1] ?? null;
  const body = drivePrefix !== null ? cleaned.slice(drivePrefix.length) : cleaned;

  const segments = body.split("/");
  const resolved: string[] = [];

  for (const segment of segments) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (resolved.length > 0 && resolved[resolved.length - 1] !== "..") {
        resolved.pop();
      } else if (!hasLeadingSlash && drivePrefix === null) {
        resolved.push("..");
      }
      continue;
    }
    resolved.push(segment);
  }

  const joined = resolved.join("/");
  if (drivePrefix !== null) {
    return joined.length > 0 ? `${drivePrefix}/${joined}` : `${drivePrefix}/`;
  }
  if (hasLeadingSlash) {
    return `/${joined}`;
  }
  return joined;
}

function stripDriveLetter(posixPath: string): { path: string; hadDrive: boolean } {
  if (/^[A-Za-z]:\//.test(posixPath)) {
    return { path: posixPath.slice(2), hadDrive: true };
  }
  return { path: posixPath, hadDrive: false };
}

function extractPrefixMapping(rawNormalized: string, workspacePath: string): PathMapping | null {
  if (rawNormalized === workspacePath) {
    return null;
  }

  const rawSegments = rawNormalized.split("/").filter((s) => s.length > 0);
  const wsSegments = workspacePath.split("/").filter((s) => s.length > 0);

  let commonSuffix = 0;
  while (
    commonSuffix < rawSegments.length &&
    commonSuffix < wsSegments.length &&
    rawSegments[rawSegments.length - 1 - commonSuffix] ===
      wsSegments[wsSegments.length - 1 - commonSuffix]
  ) {
    commonSuffix += 1;
  }

  if (commonSuffix === 0) {
    return null;
  }

  const fromPrefixRaw = rawSegments.slice(0, rawSegments.length - commonSuffix).join("/");
  const toPrefix = wsSegments.slice(0, wsSegments.length - commonSuffix).join("/");

  const hasDrive = /^[A-Za-z]:\//.test(rawNormalized);
  const isAbs = rawNormalized.startsWith("/");
  let from = fromPrefixRaw;
  if (isAbs && !hasDrive) {
    from = from.length > 0 ? `/${from}` : "/";
  }

  if (from === toPrefix) {
    return null;
  }

  return { from, to: toPrefix };
}

function applyPrefixMapping(normalized: string, mapping: PathMapping): string | null {
  const fromNorm = normalizeCoveragePath(mapping.from).replace(/\/+$/, "");
  const toNorm = normalizeCoveragePath(mapping.to).replace(/\/+$/, "");

  if (fromNorm.length === 0) {
    return null;
  }

  if (normalized === fromNorm) {
    return toNorm;
  }

  if (normalized.startsWith(`${fromNorm}/`)) {
    const remainder = normalized.slice(fromNorm.length + 1);
    return toNorm.length > 0 ? `${toNorm}/${remainder}` : remainder;
  }

  return null;
}

interface WorkspaceEntry {
  path: string;
  segments: string[];
  lowerSegments: string[];
}

/**
 * Infers the owning project or nested test folder directory for a workspace-relative coverage
 * report path by stripping trailing `/coverage/...` or `/TestResults/...` segments.
 * Returns `""` for reports rooted at the workspace root.
 */
export function inferReportBaseDir(reportRelativePath: string): string {
  const normalized = normalizeCoveragePath(reportRelativePath).replace(/^\/+/, "");
  if (normalized.length === 0) {
    return "";
  }

  const segments = normalized.split("/");
  const coverageIdx = segments.indexOf("coverage");
  if (coverageIdx >= 0) {
    return segments.slice(0, coverageIdx).join("/");
  }

  const testResultsIdx = segments.findIndex((segment) => segment.toLowerCase() === "testresults");
  if (testResultsIdx >= 0) {
    return segments.slice(0, testResultsIdx).join("/");
  }

  const dir = path.posix.dirname(normalized);
  return dir === "." ? "" : dir;
}

export interface PathRebaserOptions {
  /** Optional explicit prefix mappings applied before longest-suffix matching. */
  explicitMappings?: readonly PathMapping[];
  /** Enable case-insensitive suffix matching even for non-Windows paths (default: false). */
  caseInsensitive?: boolean;
  /** Optional workspace-relative POSIX base directory for resolving relative report paths. */
  defaultBaseDir?: string;
}

/**
 * Rebases foreign/CI/container/Windows coverage report paths onto known workspace-relative
 * POSIX file paths using explicit mappings, optional report base directory resolution, and
 * longest-matching path suffix.
 */
export class PathRebaser {
  private readonly exactMap: Map<string, string>;
  private readonly lowerMap: Map<string, string>;
  private readonly entries: WorkspaceEntry[];
  private readonly explicitMappings: PathMapping[];
  private readonly detectedMappings: Map<string, PathMapping>;
  private readonly caseInsensitive: boolean;
  private readonly defaultBaseDir: string;

  constructor(workspaceFiles: Iterable<string>, options: PathRebaserOptions = {}) {
    this.explicitMappings = [...(options.explicitMappings ?? [])];
    this.caseInsensitive = options.caseInsensitive ?? false;
    this.defaultBaseDir = normalizeCoveragePath(options.defaultBaseDir ?? "").replace(
      /^\/+|\/+$/g,
      "",
    );
    this.exactMap = new Map<string, string>();
    this.lowerMap = new Map<string, string>();
    this.entries = [];
    this.detectedMappings = new Map<string, PathMapping>();

    const seen = new Set<string>();
    for (const file of workspaceFiles) {
      const normalized = normalizeCoveragePath(file).replace(/^\/+/, "");
      if (normalized.length === 0 || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      const segments = normalized.split("/");
      const entry: WorkspaceEntry = {
        path: normalized,
        segments,
        lowerSegments: segments.map((s) => s.toLowerCase()),
      };
      this.entries.push(entry);
      this.exactMap.set(normalized, normalized);
      const lowerKey = normalized.toLowerCase();
      if (!this.lowerMap.has(lowerKey)) {
        this.lowerMap.set(lowerKey, normalized);
      }
    }
  }

  /**
   * Creates a lightweight view sharing this rebaser's precomputed indexes and discovered
   * mappings, scoped to resolve relative report paths against `baseDir`.
   */
  withBaseDir(baseDir: string): PathRebaser {
    const normalizedBaseDir = normalizeCoveragePath(baseDir).replace(/^\/+|\/+$/g, "");
    const view = Object.create(PathRebaser.prototype) as {
      exactMap: Map<string, string>;
      lowerMap: Map<string, string>;
      entries: WorkspaceEntry[];
      explicitMappings: PathMapping[];
      detectedMappings: Map<string, PathMapping>;
      caseInsensitive: boolean;
      defaultBaseDir: string;
    };
    view.exactMap = this.exactMap;
    view.lowerMap = this.lowerMap;
    view.entries = this.entries;
    view.explicitMappings = this.explicitMappings;
    view.detectedMappings = this.detectedMappings;
    view.caseInsensitive = this.caseInsensitive;
    view.defaultBaseDir = normalizedBaseDir;
    return view as unknown as PathRebaser;
  }

  private resolveAgainstBaseDir(relativeNormalized: string): string | null {
    if (this.defaultBaseDir.length === 0) {
      return null;
    }

    const tryCandidate = (baseDir: string): string | null => {
      const combined =
        baseDir.length > 0
          ? normalizeCoveragePath(`${baseDir}/${relativeNormalized}`)
          : normalizeCoveragePath(relativeNormalized);
      if (combined.length === 0 || combined.startsWith("..") || combined.startsWith("/")) {
        return null;
      }
      const exact = this.exactMap.get(combined);
      if (exact !== undefined) {
        return exact;
      }
      if (this.caseInsensitive) {
        return this.lowerMap.get(combined.toLowerCase()) ?? null;
      }
      return null;
    };

    const direct = tryCandidate(this.defaultBaseDir);
    if (direct !== null) {
      return direct;
    }

    // If the report originates inside a nested test folder (e.g. `packages/api/tests/unit`),
    // also probe ancestors above those test directory segments (`packages/api/tests`, `packages/api`).
    if (hasTestDirectorySegment(this.defaultBaseDir)) {
      const segments = this.defaultBaseDir.split("/");
      let idx = segments.length - 1;
      while (idx >= 0) {
        const current = segments[idx];
        const parent = segments.slice(0, idx).join("/");
        const match = tryCandidate(parent);
        if (match !== null) {
          return match;
        }
        if (current !== undefined && !isTestDirectorySegment(current)) {
          break;
        }
        idx -= 1;
      }
    }

    return null;
  }

  /**
   * Attempts to rebase a raw coverage path to a known workspace-relative POSIX path.
   * Returns `null` if no unambiguous match exists.
   */
  rebase(rawPath: string): string | null {
    const normalized = normalizeCoveragePath(rawPath);
    if (normalized.length === 0) {
      return null;
    }

    // 1. Explicit caller-provided prefix mappings take priority.
    for (const mapping of this.explicitMappings) {
      const mapped = applyPrefixMapping(normalized, mapping);
      if (mapped !== null && this.exactMap.has(mapped)) {
        return mapped;
      }
    }

    // 2. Direct exact match.
    const withoutLeadingSlash = normalized.replace(/^\/+/, "");
    const exactMatch = this.exactMap.get(withoutLeadingSlash);
    if (exactMatch !== undefined) {
      return exactMatch;
    }

    // 2.5 Contextual base-dir resolution for relative paths emitted by nested coverage reports.
    const isRelative = !normalized.startsWith("/") && !/^[A-Za-z]:\//.test(normalized);
    if (isRelative && this.defaultBaseDir.length > 0) {
      const baseMatch = this.resolveAgainstBaseDir(normalized);
      if (baseMatch !== null) {
        return baseMatch;
      }
    }

    // 3. Previously detected prefix mappings help disambiguate short/ambiguous suffixes.
    for (const mapping of this.detectedMappings.values()) {
      const mapped = applyPrefixMapping(normalized, mapping);
      if (mapped !== null && this.exactMap.has(mapped)) {
        return mapped;
      }
    }

    // 4. Longest matching suffix on POSIX segment boundaries.
    const { path: stripped, hadDrive } = stripDriveLetter(normalized);
    const incomingSegments = stripped.split("/").filter((s) => s.length > 0);
    if (incomingSegments.length === 0) {
      return null;
    }

    const match = this.findLongestSuffixMatch(incomingSegments, false);
    if (match !== null) {
      this.recordMapping(normalized, match);
      return match;
    }

    // 5. Optional case-insensitive fallback (always enabled for Windows drive-letter paths).
    if (this.caseInsensitive || hadDrive) {
      const ciExact = this.lowerMap.get(stripped.replace(/^\/+/, "").toLowerCase());
      if (ciExact !== undefined) {
        return ciExact;
      }
      const ciMatch = this.findLongestSuffixMatch(
        incomingSegments.map((s) => s.toLowerCase()),
        true,
      );
      if (ciMatch !== null) {
        this.recordMapping(normalized, ciMatch);
        return ciMatch;
      }
    }

    return null;
  }

  /**
   * Rebases a Cobertura XML `(filename, sources)` pair by trying `<source>/<filename>`
   * combinations first, then falling back to the raw `filename`.
   */
  rebaseCobertura(filename: string, sources: readonly string[] = []): string | null {
    for (const source of sources) {
      const combined = `${normalizeCoveragePath(source).replace(/\/+$/, "")}/${normalizeCoveragePath(filename).replace(/^\/+/, "")}`;
      const match = this.rebase(combined);
      if (match !== null) {
        return match;
      }
    }
    return this.rebase(filename);
  }

  /**
   * Returns deduplicated prefix mappings discovered while rebasing coverage paths.
   */
  getDetectedMappings(): PathMapping[] {
    return [...this.detectedMappings.values()];
  }

  private findLongestSuffixMatch(
    incomingSegments: readonly string[],
    caseInsensitive: boolean,
  ): string | null {
    let bestLength = 0;
    let bestMatches: string[] = [];

    for (const entry of this.entries) {
      const targetSegments = caseInsensitive ? entry.lowerSegments : entry.segments;
      const maxOverlap = Math.min(incomingSegments.length, targetSegments.length);
      let overlap = 0;

      while (
        overlap < maxOverlap &&
        incomingSegments[incomingSegments.length - 1 - overlap] ===
          targetSegments[targetSegments.length - 1 - overlap]
      ) {
        overlap += 1;
      }

      if (overlap === 0) {
        continue;
      }

      if (overlap > bestLength) {
        bestLength = overlap;
        bestMatches = [entry.path];
      } else if (overlap === bestLength) {
        bestMatches.push(entry.path);
      }
    }

    // Only accept unambiguous matches; if tied, prefer a match whose prefix matches a known mapping.
    if (bestMatches.length === 1) {
      return bestMatches[0] ?? null;
    }

    return null;
  }

  private recordMapping(rawNormalized: string, workspacePath: string): void {
    const mapping = extractPrefixMapping(rawNormalized, workspacePath);
    if (mapping === null) {
      return;
    }
    const key = `${mapping.from}=>${mapping.to}`;
    if (!this.detectedMappings.has(key)) {
      this.detectedMappings.set(key, mapping);
    }
  }
}

/**
 * Creates a reusable {@link PathRebaser} for a workspace file list.
 */
export function createPathRebaser(
  workspaceFiles: Iterable<string>,
  explicitMappings?: readonly PathMapping[],
  options?: Omit<PathRebaserOptions, "explicitMappings">,
): PathRebaser {
  return new PathRebaser(workspaceFiles, {
    ...options,
    explicitMappings,
  });
}

/**
 * One-shot helper to rebase a single foreign coverage path against known workspace files.
 */
export function rebaseCoveragePath(
  rawPath: string,
  workspaceFiles: Iterable<string>,
  explicitMappings?: readonly PathMapping[],
): string | null {
  return createPathRebaser(workspaceFiles, explicitMappings).rebase(rawPath);
}
