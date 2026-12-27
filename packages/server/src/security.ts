import { randomBytes, timingSafeEqual } from "node:crypto";
import { realpathSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";

export const SESSION_TOKEN_HEADER = "x-ata-token";
export const SESSION_TOKEN_COOKIE = "ata_token";
export const SESSION_TOKEN_QUERY_PARAM = "token";

/**
 * Generates a cryptographically random 256-bit hex session token.
 */
export function generateSessionToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Constant-time string comparison for session tokens.
 */
export function tokensEqual(expected: string, candidate: string | undefined): boolean {
  if (candidate === undefined || candidate.length === 0) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, "utf8");
  const candidateBuf = Buffer.from(candidate, "utf8");
  if (expectedBuf.length !== candidateBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, candidateBuf);
}

/**
 * Returns the set of allowed `Host` values for a localhost server bound to `port`.
 */
export function getAllowedHosts(port: number): ReadonlySet<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

/**
 * Validates the HTTP `Host` header against `127.0.0.1:<port>` and `localhost:<port>`
 * to block DNS rebinding attacks.
 */
export function isAllowedHostHeader(hostHeader: string | undefined, expectedPort: number): boolean {
  if (hostHeader === undefined) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  if (normalized.length === 0 || normalized.includes("/") || normalized.includes("@")) {
    return false;
  }
  return getAllowedHosts(expectedPort).has(normalized);
}

/**
 * Returns true if `origin` is a valid `http://127.0.0.1:<port>` or `http://localhost:<port>` origin.
 */
export function isLoopbackHttpOrigin(origin: string): boolean {
  const trimmed = origin.trim();
  if (trimmed.length === 0 || trimmed === "null") {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:") {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  return (hostname === "127.0.0.1" || hostname === "localhost") && parsed.pathname === "/";
}

/**
 * Validates the HTTP `Origin` header (when present) to block cross-site requests (CSRF).
 * Requests without an `Origin` header (e.g., direct navigation or CLI clients) are allowed.
 * Optional `additionalAllowedOrigins` are accepted only if they are strict `http://` loopback origins.
 */
export function isAllowedOriginHeader(
  originHeader: string | undefined,
  expectedPort: number,
  additionalAllowedOrigins?: readonly string[],
): boolean {
  if (originHeader === undefined) {
    return true;
  }
  const trimmed = originHeader.trim();
  if (trimmed.length === 0 || trimmed === "null") {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "http:") {
    return false;
  }
  if (getAllowedHosts(expectedPort).has(parsed.host.toLowerCase())) {
    return true;
  }

  if (additionalAllowedOrigins && additionalAllowedOrigins.length > 0) {
    const normalizedCandidate = parsed.origin.toLowerCase();
    for (const allowed of additionalAllowedOrigins) {
      if (!isLoopbackHttpOrigin(allowed)) {
        continue;
      }
      if (new URL(allowed.trim()).origin.toLowerCase() === normalizedCandidate) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Parses `ata_token=<value>` from a raw `Cookie` header.
 */
export function parseCookieToken(cookieHeader: string | undefined): string | undefined {
  if (cookieHeader === undefined || cookieHeader.length === 0) {
    return undefined;
  }

  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const name = pair.slice(0, eqIdx).trim();
    if (name !== SESSION_TOKEN_COOKIE) {
      continue;
    }
    const rawValue = pair.slice(eqIdx + 1).trim();
    if (rawValue.length === 0) {
      return undefined;
    }
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }
  return undefined;
}

/**
 * Extracts the session token from `X-ATA-Token` header or `ata_token` cookie.
 */
export function extractSessionToken(req: IncomingMessage): string | undefined {
  const headerValue = req.headers[SESSION_TOKEN_HEADER];
  if (typeof headerValue === "string" && headerValue.trim().length > 0) {
    return headerValue.trim();
  }
  if (Array.isArray(headerValue) && headerValue[0] && headerValue[0].trim().length > 0) {
    return headerValue[0].trim();
  }

  return parseCookieToken(req.headers.cookie);
}

/**
 * Builds the `Set-Cookie` header value used during initial browser bootstrap.
 */
export function buildSessionCookieHeader(token: string): string {
  return `${SESSION_TOKEN_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`;
}

/**
 * Returns true if a raw URL path contains `..` traversal segments (plain or percent-encoded)
 * before WHATWG URL normalization collapses them.
 */
export function hasRawPathTraversal(rawUrl: string): boolean {
  const pathPart = rawUrl.split("?", 1)[0] ?? rawUrl;
  const segments = pathPart.split("/");
  for (const segment of segments) {
    if (segment === "..") {
      return true;
    }
    try {
      const decoded = decodeURIComponent(segment);
      if (
        decoded === ".." ||
        decoded.includes("/../") ||
        decoded.startsWith("../") ||
        decoded.endsWith("/..")
      ) {
        return true;
      }
      if (decoded.includes("\\..\\") || decoded.startsWith("..\\") || decoded.endsWith("\\..")) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function isInsideRoot(rootDir: string, candidatePath: string): boolean {
  const normalizedRoot = rootDir.endsWith(path.sep) ? rootDir : `${rootDir}${path.sep}`;
  return candidatePath === rootDir || candidatePath.startsWith(normalizedRoot);
}

function tryRealpath(targetPath: string): string | null {
  try {
    return realpathSync(targetPath);
  } catch {
    return null;
  }
}

export type SafePathResult =
  | { ok: true; absolutePath: string; relativePosixPath: string }
  | { ok: false; reason: "invalid" | "traversal"; message: string };

/**
 * Strictly validates that a requested workspace-relative file path resolves inside
 * `workspaceRoot` (blocking absolute paths, `..` traversal, null bytes, and symlinks
 * escaping the workspace root).
 */
export function resolveSafeWorkspaceFilePath(
  workspaceRoot: string,
  requestedPath: string,
): SafePathResult {
  if (typeof requestedPath !== "string" || requestedPath.trim().length === 0) {
    return { ok: false, reason: "invalid", message: "File path must be a non-empty string." };
  }

  if (requestedPath.includes("\0")) {
    return { ok: false, reason: "invalid", message: "File path contains invalid null byte." };
  }

  const trimmed = requestedPath.trim();
  const posixCandidate = trimmed.replace(/\\/g, "/");

  if (
    path.isAbsolute(trimmed) ||
    posixCandidate.startsWith("/") ||
    /^[A-Za-z]:/.test(posixCandidate)
  ) {
    return {
      ok: false,
      reason: "traversal",
      message: "Absolute file paths are not permitted.",
    };
  }

  const resolvedRoot = path.resolve(workspaceRoot);
  const canonicalRoot = tryRealpath(resolvedRoot) ?? resolvedRoot;
  const resolvedCandidate = path.resolve(canonicalRoot, trimmed);

  if (!isInsideRoot(canonicalRoot, resolvedCandidate) || resolvedCandidate === canonicalRoot) {
    return {
      ok: false,
      reason: "traversal",
      message: "Requested path escapes the active workspace root.",
    };
  }

  // Verify symlink targets cannot escape the workspace root.
  const canonicalCandidate = tryRealpath(resolvedCandidate);
  if (canonicalCandidate !== null) {
    if (!isInsideRoot(canonicalRoot, canonicalCandidate) || canonicalCandidate === canonicalRoot) {
      return {
        ok: false,
        reason: "traversal",
        message: "Requested path resolves outside the active workspace root.",
      };
    }
  }

  const relPosix = path.relative(canonicalRoot, resolvedCandidate).replace(/\\/g, "/");
  return {
    ok: true,
    absolutePath: canonicalCandidate ?? resolvedCandidate,
    relativePosixPath: relPosix,
  };
}

/**
 * Resolves a requested static asset URL pathname strictly inside `staticRoot`.
 */
export function resolveSafeStaticFilePath(staticRoot: string, pathname: string): string | null {
  if (pathname.includes("\0")) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }

  const relative = decoded.replace(/^\/+/, "");
  const resolvedRoot = path.resolve(staticRoot);
  const canonicalRoot = tryRealpath(resolvedRoot) ?? resolvedRoot;
  const candidate = path.resolve(canonicalRoot, relative);

  if (!isInsideRoot(canonicalRoot, candidate)) {
    return null;
  }

  const canonicalCandidate = tryRealpath(candidate);
  if (canonicalCandidate !== null && !isInsideRoot(canonicalRoot, canonicalCandidate)) {
    return null;
  }

  return canonicalCandidate ?? candidate;
}

export interface SecurityCheckResult {
  allowed: boolean;
  statusCode?: number;
  error?: string;
}

/**
 * Evaluates Host and Origin headers and, when required, the session token.
 */
export function verifyRequestSecurity(
  req: IncomingMessage,
  expectedPort: number,
  expectedToken: string,
  options: { requireToken: boolean; additionalAllowedOrigins?: readonly string[] },
): SecurityCheckResult {
  if (!isAllowedHostHeader(req.headers.host, expectedPort)) {
    return {
      allowed: false,
      statusCode: 403,
      error: "Forbidden: invalid Host header.",
    };
  }

  const originHeader =
    typeof req.headers.origin === "string" ? req.headers.origin : req.headers.origin?.[0];
  if (!isAllowedOriginHeader(originHeader, expectedPort, options.additionalAllowedOrigins)) {
    return {
      allowed: false,
      statusCode: 403,
      error: "Forbidden: cross-origin request rejected.",
    };
  }

  if (options.requireToken) {
    const candidateToken = extractSessionToken(req);
    if (!tokensEqual(expectedToken, candidateToken)) {
      return {
        allowed: false,
        statusCode: 403,
        error: "Forbidden: missing or invalid session token.",
      };
    }
  }

  return { allowed: true };
}
