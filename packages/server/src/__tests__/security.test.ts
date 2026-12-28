import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ServerInstance, startServer } from "../app.js";
import {
  hasRawPathTraversal,
  isAllowedHostHeader,
  isAllowedOriginHeader,
  resolveSafeWorkspaceFilePath,
  tokensEqual,
} from "../security.js";

const FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/polyglot-sample");

interface RawResponse {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawRequest(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

describe("security helpers", () => {
  it("validates Host headers strictly", () => {
    expect(isAllowedHostHeader("127.0.0.1:4173", 4173)).toBe(true);
    expect(isAllowedHostHeader("localhost:4173", 4173)).toBe(true);
    expect(isAllowedHostHeader("LOCALHOST:4173", 4173)).toBe(true);
    expect(isAllowedHostHeader("evil.example:4173", 4173)).toBe(false);
    expect(isAllowedHostHeader("127.0.0.1:9999", 4173)).toBe(false);
    expect(isAllowedHostHeader("127.0.0.1", 4173)).toBe(false);
    expect(isAllowedHostHeader(undefined, 4173)).toBe(false);
  });

  it("validates Origin headers strictly", () => {
    expect(isAllowedOriginHeader(undefined, 4173)).toBe(true);
    expect(isAllowedOriginHeader("http://127.0.0.1:4173", 4173)).toBe(true);
    expect(isAllowedOriginHeader("http://localhost:4173", 4173)).toBe(true);
    expect(isAllowedOriginHeader("https://evil.example", 4173)).toBe(false);
    expect(isAllowedOriginHeader("https://127.0.0.1:4173", 4173)).toBe(false);
    expect(isAllowedOriginHeader("http://127.0.0.1:9999", 4173)).toBe(false);
    expect(isAllowedOriginHeader("null", 4173)).toBe(false);
  });

  it("compares tokens in constant time", () => {
    expect(tokensEqual("secret-token", "secret-token")).toBe(true);
    expect(tokensEqual("secret-token", "secret-tokeN")).toBe(false);
    expect(tokensEqual("secret-token", "short")).toBe(false);
    expect(tokensEqual("secret-token", undefined)).toBe(false);
  });

  it("detects raw path traversal segments", () => {
    expect(hasRawPathTraversal("/api/files/../../etc/passwd")).toBe(true);
    expect(hasRawPathTraversal("/api/files/..%2F..%2Fetc%2Fpasswd")).toBe(true);
    expect(hasRawPathTraversal("/api/files/ts-app%2Fsrc%2Feligibility.ts")).toBe(false);
  });

  it("blocks path traversal and symlink escapes outside workspace root", () => {
    const tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-sec-path-"));
    try {
      const workspaceDir = path.join(tempDir, "workspace");
      const outsideFile = path.join(tempDir, "secret.txt");
      mkdirSync(workspaceDir, { recursive: true });
      writeFileSync(path.join(workspaceDir, "safe.ts"), "export const x = 1;\n", "utf8");
      writeFileSync(outsideFile, "top-secret", "utf8");
      symlinkSync(outsideFile, path.join(workspaceDir, "escape.ts"));

      expect(resolveSafeWorkspaceFilePath(workspaceDir, "safe.ts").ok).toBe(true);
      expect(resolveSafeWorkspaceFilePath(workspaceDir, "../../etc/passwd")).toMatchObject({
        ok: false,
        reason: "traversal",
      });
      expect(resolveSafeWorkspaceFilePath(workspaceDir, "/etc/passwd")).toMatchObject({
        ok: false,
        reason: "traversal",
      });
      expect(resolveSafeWorkspaceFilePath(workspaceDir, "escape.ts")).toMatchObject({
        ok: false,
        reason: "traversal",
      });
      expect(resolveSafeWorkspaceFilePath(workspaceDir, "safe.ts\0.png")).toMatchObject({
        ok: false,
        reason: "invalid",
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("HTTP localhost security middleware", () => {
  let tempDir: string;
  let instance: ServerInstance;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-http-sec-"));
    const staticDir = path.join(tempDir, "ui-dist");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(
      path.join(staticDir, "index.html"),
      "<!doctype html><html><head><title>ATA</title></head><body><div id='root'></div></body></html>",
      "utf8",
    );
    writeFileSync(path.join(staticDir, "app.js"), "console.log('ok');", "utf8");

    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      workspacePath: FIXTURE_DIR,
      reportPaths: ["golden-reports/*"],
      staticDir,
      storePath: path.join(tempDir, "workspaces.json"),
    });
  });

  afterEach(async () => {
    await instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("refuses to bind non-loopback host addresses", async () => {
    await expect(startServer({ host: "0.0.0.0", port: 0 })).rejects.toThrow(/non-loopback/);
  });

  it("blocks spoofed Host header with 403", async () => {
    const res = await rawRequest(instance.port, {
      path: "/api/health",
      headers: { Host: `evil.example:${instance.port}` },
    });
    expect(res.statusCode).toBe(403);

    const wrongPort = await rawRequest(instance.port, {
      path: "/api/health",
      headers: { Host: "127.0.0.1:1" },
    });
    expect(wrongPort.statusCode).toBe(403);
  });

  it("blocks cross-origin Origin header with 403", async () => {
    const res = await rawRequest(instance.port, {
      path: "/api/health",
      headers: { Origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(403);

    const nullOrigin = await rawRequest(instance.port, {
      path: "/api/workspace",
      headers: { Origin: "null" },
    });
    expect(nullOrigin.statusCode).toBe(403);

    const sameOrigin = await rawRequest(instance.port, {
      path: "/api/health",
      headers: { Origin: `http://127.0.0.1:${instance.port}` },
    });
    expect(sameOrigin.statusCode).toBe(200);
  });

  it("requires valid X-ATA-Token on POST /api/workspace/select", async () => {
    const body = JSON.stringify({ path: FIXTURE_DIR, reportPaths: ["golden-reports/*"] });

    const missing = await rawRequest(instance.port, {
      method: "POST",
      path: "/api/workspace/select",
      headers: { "Content-Type": "application/json" },
      body,
    });
    expect(missing.statusCode).toBe(403);

    const wrong = await rawRequest(instance.port, {
      method: "POST",
      path: "/api/workspace/select",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": "wrong-token",
      },
      body,
    });
    expect(wrong.statusCode).toBe(403);

    const ok = await rawRequest(instance.port, {
      method: "POST",
      path: "/api/workspace/select",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body,
    });
    expect(ok.statusCode).toBe(200);
  });

  it("enforces session token and Origin checks on DELETE /api/workspaces/recent", async () => {
    const targetPath = "/tmp/stale-workspace";

    const missing = await rawRequest(instance.port, {
      method: "DELETE",
      path: `/api/workspaces/recent?path=${encodeURIComponent(targetPath)}`,
    });
    expect(missing.statusCode).toBe(403);

    const wrong = await rawRequest(instance.port, {
      method: "DELETE",
      path: `/api/workspaces/recent?path=${encodeURIComponent(targetPath)}`,
      headers: { "X-ATA-Token": "wrong-token" },
    });
    expect(wrong.statusCode).toBe(403);

    const crossOrigin = await rawRequest(instance.port, {
      method: "DELETE",
      path: `/api/workspaces/recent?path=${encodeURIComponent(targetPath)}`,
      headers: {
        Origin: "https://evil.example",
        "X-ATA-Token": instance.token,
      },
    });
    expect(crossOrigin.statusCode).toBe(403);

    const ok = await rawRequest(instance.port, {
      method: "DELETE",
      path: `/api/workspaces/recent?path=${encodeURIComponent(targetPath)}`,
      headers: { "X-ATA-Token": instance.token },
    });
    expect(ok.statusCode).toBe(200);
  });

  it("blocks path traversal on /api/file and /api/files/*", async () => {
    const queryTraversal = await rawRequest(instance.port, {
      path: "/api/file?path=../../etc/passwd",
    });
    expect(queryTraversal.statusCode).toBe(403);

    const rawTraversal = await rawRequest(instance.port, {
      path: "/api/files/../../etc/passwd",
    });
    expect(rawTraversal.statusCode).toBe(403);

    const encodedTraversal = await rawRequest(instance.port, {
      path: "/api/files/..%2F..%2Fetc%2Fpasswd",
    });
    expect(encodedTraversal.statusCode).toBe(403);
  });

  it("sets HttpOnly SameSite=Strict cookie and injects token only on authenticated bootstrap", async () => {
    const unauth = await rawRequest(instance.port, { path: "/" });
    expect(unauth.statusCode).toBe(200);
    expect(unauth.body).not.toContain(instance.token);
    expect(unauth.headers["set-cookie"]).toBeUndefined();

    const bootstrap = await rawRequest(instance.port, {
      path: `/?token=${encodeURIComponent(instance.token)}`,
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.body).toContain(`<meta name="ata-token" content="${instance.token}">`);
    const cookieHeader = bootstrap.headers["set-cookie"]?.[0] ?? "";
    expect(cookieHeader).toContain(`ata_token=${encodeURIComponent(instance.token)}`);
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Strict");

    const asset = await rawRequest(instance.port, { path: "/app.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toContain("text/javascript");
    expect(asset.body).toContain("console.log('ok')");
  });

  it("enforces token on GET API reads when requireTokenForApiReads is enabled", async () => {
    const locked = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath: path.join(tempDir, "locked-workspaces.json"),
      requireTokenForApiReads: true,
    });
    try {
      const healthRes = await rawRequest(locked.port, { path: "/api/health" });
      expect(healthRes.statusCode).toBe(200);

      const unauth = await rawRequest(locked.port, { path: "/api/workspaces/recent" });
      expect(unauth.statusCode).toBe(403);

      const auth = await rawRequest(locked.port, {
        path: "/api/workspaces/recent",
        headers: { "X-ATA-Token": locked.token },
      });
      expect(auth.statusCode).toBe(200);
    } finally {
      await locked.close();
    }
  });

  it("allows opted-in loopback dev origins while still rejecting non-loopback origins", async () => {
    const devServer = await startServer({
      host: "127.0.0.1",
      port: 0,
      storePath: path.join(tempDir, "dev-workspaces.json"),
      allowedOrigins: ["http://127.0.0.1:5173", "https://evil.example"],
    });
    try {
      const allowedDevOrigin = await rawRequest(devServer.port, {
        path: "/api/health",
        headers: { Origin: "http://127.0.0.1:5173" },
      });
      expect(allowedDevOrigin.statusCode).toBe(200);

      // Non-loopback origins must NEVER be permitted, even if passed in allowedOrigins.
      const blockedExternal = await rawRequest(devServer.port, {
        path: "/api/health",
        headers: { Origin: "https://evil.example" },
      });
      expect(blockedExternal.statusCode).toBe(403);

      // Default server without allowedOrigins still rejects port 5173.
      const defaultRejectsDev = await rawRequest(instance.port, {
        path: "/api/health",
        headers: { Origin: "http://127.0.0.1:5173" },
      });
      expect(defaultRejectsDev.statusCode).toBe(403);
    } finally {
      await devServer.close();
    }
  });
});
