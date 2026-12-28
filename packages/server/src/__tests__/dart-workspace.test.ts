import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FileDetailResponse, RunCommandsResponse } from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyzeWorkspace } from "../analyzer.js";
import { type ServerInstance, startServer } from "../app.js";

const DART_FIXTURE_DIR = path.resolve(import.meta.dirname, "../../../../fixtures/dart-sample");

describe("Flutter / Dart workspace server integration", () => {
  let tempDir: string;
  let instance: ServerInstance | undefined;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-dart-server-test-"));
  });

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = undefined;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("analyzes fixtures/dart-sample with graceful warnings when SDK and BRDA records are absent", async () => {
    const analysis = await analyzeWorkspace(DART_FIXTURE_DIR, { dartSdkPathEnv: "" });
    expect(analysis.ecosystems).toEqual(["flutter-dart"]);
    expect(analysis.files.map((f) => f.path)).toEqual(["lib/billing_service.dart"]);
    expect(analysis.summary.excludedFiles).toBe(1);
    expect(analysis.warnings.some((w) => w.includes("Dart SDK"))).toBe(true);
    expect(analysis.warnings.some((w) => w.includes("without branch records (BRDA:)"))).toBe(true);
  });

  it("serves language: 'dart', runner commands, and unavailable mutation audit status", async () => {
    instance = await startServer({
      host: "127.0.0.1",
      port: 0,
      workspacePath: DART_FIXTURE_DIR,
      storePath: path.join(tempDir, "workspaces.json"),
    });

    const fileRes = await fetch(`${instance.url}/api/file?path=lib/billing_service.dart`);
    expect(fileRes.status).toBe(200);
    const filePayload = (await fileRes.json()) as FileDetailResponse;
    expect(filePayload.language).toBe("dart");

    const filteredRes = await fetch(`${instance.url}/api/workspace`);
    expect(filteredRes.status).toBe(200);

    const commandsRes = await fetch(`${instance.url}/api/runs/commands`);
    expect(commandsRes.status).toBe(200);
    const commandsPayload = (await commandsRes.json()) as RunCommandsResponse;
    expect(commandsPayload.commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ecosystem: "flutter-dart",
          displayCommand: "dart test --coverage=coverage",
        }),
        expect.objectContaining({
          ecosystem: "flutter-dart",
          displayCommand: "dart analyze",
        }),
      ]),
    );

    const mutRes = await fetch(`${instance.url}/api/mutation-audit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-ATA-Token": instance.token,
      },
      body: JSON.stringify({
        workspacePath: DART_FIXTURE_DIR,
        filePath: "lib/billing_service.dart",
        ecosystem: "flutter-dart",
      }),
    });
    expect(mutRes.status).toBe(200);
    const mutPayload = (await mutRes.json()) as {
      status: string;
      available: boolean;
      setupHint: string;
    };
    expect(mutPayload.status).toBe("unavailable");
    expect(mutPayload.available).toBe(false);
    expect(mutPayload.setupHint).toContain("Flutter/Dart");
  });
});
