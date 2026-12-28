import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FileAnalysisRecord } from "@ata/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectReportEcosystem, detectWorkspace } from "../detector.js";
import { evaluateExclusion, isDartBarrelExportFile } from "../exclusions.js";
import { buildTargetedAgentPrompt, detectTestFrameworkHint } from "../exporters.js";
import { detectRunnerCommands } from "../runner.js";
import { isTestFile, linkTestFiles } from "../test-linker.js";
import { configureTestingSetup } from "../testing-setup-configurator.js";
import { detectTestingSetupGaps } from "../testing-setup-detector.js";

describe("Flutter / Dart core support", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "ata-dart-core-test-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("detects Flutter vs pure Dart pubspec.yaml projects, skips .dart_tool, and classifies Dart lcov.info", () => {
    const flutterDir = path.join(tempDir, "mobile_app");
    const dartDir = path.join(tempDir, "core_pkg");
    mkdirSync(path.join(flutterDir, "lib"), { recursive: true });
    mkdirSync(path.join(flutterDir, ".dart_tool"), { recursive: true });
    mkdirSync(path.join(flutterDir, "coverage"), { recursive: true });
    mkdirSync(path.join(dartDir, "lib"), { recursive: true });

    writeFileSync(
      path.join(flutterDir, "pubspec.yaml"),
      "name: mobile_app\ndependencies:\n  flutter:\n    sdk: flutter\ndev_dependencies:\n  flutter_test:\n    sdk: flutter\n",
    );
    writeFileSync(path.join(flutterDir, "lib", "home.dart"), "class Home {}\n");
    writeFileSync(path.join(flutterDir, "lib", "home.g.dart"), "// generated\n");
    writeFileSync(path.join(flutterDir, ".dart_tool", "cache.dart"), "class Cache {}\n");
    writeFileSync(
      path.join(flutterDir, "coverage", "lcov.info"),
      "SF:lib/home.dart\nDA:1,1\nend_of_record\n",
    );

    writeFileSync(
      path.join(dartDir, "pubspec.yaml"),
      "name: core_pkg\ndev_dependencies:\n  test: ^1.25.0\n",
    );
    writeFileSync(path.join(dartDir, "lib", "calc.dart"), "int add(int a, int b) => a + b;\n");

    const detection = detectWorkspace(tempDir);
    expect(detection.ecosystems).toEqual(["flutter-dart"]);
    expect(detection.projects.find((p) => p.name === "mobile_app")?.isFlutter).toBe(true);
    expect(detection.projects.find((p) => p.name === "core_pkg")?.isFlutter).toBeUndefined();
    expect(detection.sourceFiles).toEqual(["core_pkg/lib/calc.dart", "mobile_app/lib/home.dart"]);
    expect(detection.excludedFiles.some((f) => f.path === "mobile_app/lib/home.g.dart")).toBe(true);
    expect(detection.reports[0]?.ecosystem).toBe("flutter-dart");
    expect(detectReportEcosystem("coverage/lcov.info", "lcov", "SF:lib/foo.dart\nDA:1,1\n")).toBe(
      "flutter-dart",
    );
  });

  it("excludes generated Dart files and barrel export-only Dart files", () => {
    expect(evaluateExclusion("lib/model.freezed.dart", "flutter-dart").excluded).toBe(true);
    expect(evaluateExclusion("lib/service.mocks.dart", "flutter-dart").excluded).toBe(true);
    expect(evaluateExclusion("lib/router.gr.dart", "flutter-dart").excluded).toBe(true);
    expect(isDartBarrelExportFile("export 'src/a.dart';\nexport 'src/b.dart' show Foo;\n")).toBe(
      true,
    );
    expect(
      evaluateExclusion("lib/my_pkg.dart", "flutter-dart", {
        content: "library my_pkg;\nexport 'src/a.dart';\n",
      }).excluded,
    ).toBe(true);
    expect(isDartBarrelExportFile("export 'src/a.dart';\nint compute() => 1;\n")).toBe(false);
  });

  it("links *_test.dart files via mirrored paths and package:/relative imports", () => {
    expect(isTestFile("test/billing_service_test.dart")).toBe(true);
    expect(isTestFile("integration_test/checkout_flow.dart")).toBe(true);
    expect(isTestFile("lib/billing_service.dart")).toBe(false);

    mkdirSync(path.join(tempDir, "lib"), { recursive: true });
    mkdirSync(path.join(tempDir, "test"), { recursive: true });
    writeFileSync(path.join(tempDir, "pubspec.yaml"), "name: demo_pkg\n");
    writeFileSync(path.join(tempDir, "lib", "billing.dart"), "class Billing {}\n");
    writeFileSync(path.join(tempDir, "lib", "tax.dart"), "class Tax {}\n");
    writeFileSync(
      path.join(tempDir, "test", "billing_test.dart"),
      "import 'package:demo_pkg/tax.dart';\nvoid main() {}\n",
    );

    const links = linkTestFiles(
      tempDir,
      ["lib/billing.dart", "lib/tax.dart"],
      ["test/billing_test.dart"],
    );
    expect(links.get("lib/billing.dart")).toEqual(["test/billing_test.dart"]);
    expect(links.get("lib/tax.dart")).toEqual(["test/billing_test.dart"]);
  });

  it("infers safe flutter/dart test and analyze commands with test commands first", () => {
    const commands = detectRunnerCommands(tempDir, [
      {
        path: "mobile_app",
        name: "mobile_app",
        ecosystem: "flutter-dart",
        manifests: ["pubspec.yaml"],
        isFlutter: true,
      },
      {
        path: "core_pkg",
        name: "core_pkg",
        ecosystem: "flutter-dart",
        manifests: ["pubspec.yaml"],
      },
    ]);

    expect(commands[0]?.command).toBe("dart");
    expect(commands[0]?.args).toEqual(["test", "--coverage=coverage"]);
    expect(commands[1]?.command).toBe("flutter");
    expect(commands[1]?.args).toEqual(["test", "--coverage"]);
    expect(commands.some((c) => c.command === "flutter" && c.args[0] === "analyze")).toBe(true);
    expect(commands.some((c) => c.command === "dart" && c.args[0] === "analyze")).toBe(true);
  });

  it("detects and configures Dart/Flutter testing setup gaps safely", () => {
    mkdirSync(path.join(tempDir, "lib"), { recursive: true });
    writeFileSync(path.join(tempDir, "pubspec.yaml"), "name: bare_dart\n");
    writeFileSync(path.join(tempDir, "lib", "app.dart"), "int run() => 1;\n");

    const detection = detectWorkspace(tempDir);
    const gaps = detectTestingSetupGaps({
      workspacePath: tempDir,
      projects: detection.projects,
      sourceFiles: detection.sourceFiles,
    });

    expect(gaps.map((g) => g.category)).toEqual(
      expect.arrayContaining([
        "missing-dart-test-dependency",
        "missing-test-files",
        "missing-dart-analysis-options",
      ]),
    );

    configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-dart-test-dependency",
      projectPath: ".",
      ecosystem: "flutter-dart",
    });
    expect(readFileSync(path.join(tempDir, "pubspec.yaml"), "utf8")).toContain("test: ^1.25.0");

    configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-dart-analysis-options",
      projectPath: ".",
      ecosystem: "flutter-dart",
    });
    expect(readFileSync(path.join(tempDir, "analysis_options.yaml"), "utf8")).toContain(
      "package:lints/recommended.yaml",
    );

    configureTestingSetup({
      workspacePath: tempDir,
      category: "missing-test-files",
      projectPath: ".",
      ecosystem: "flutter-dart",
    });
    expect(readFileSync(path.join(tempDir, "test", "smoke_test.dart"), "utf8")).toContain(
      "package:test/test.dart",
    );
  });

  it("formats Dart agent prompts with dart fences and framework/mock hints", () => {
    const file: FileAnalysisRecord = {
      path: "lib/billing.dart",
      ecosystem: "flutter-dart",
      commits90d: 2,
      inCurrentDiff: false,
      changedLinesInDiff: [],
      isCoverageStale: false,
      coveredLines: [1],
      uncoveredLines: [2],
      totalLines: 2,
      lineCoveragePct: 50,
      totalBranches: 0,
      coveredBranches: 0,
      branchCoveragePct: 0,
      branches: [],
      symbols: [],
      linkedTestFiles: ["test/billing_test.dart"],
      survivingMutants: [],
      advisories: [],
      riskScore: 4,
      excluded: false,
    };

    expect(
      detectTestFrameworkHint("flutter-dart", [
        {
          path: "test/billing_test.dart",
          content:
            "import 'package:flutter_test/flutter_test.dart';\nimport 'package:mocktail/mocktail.dart';\n",
        },
      ]),
    ).toBe("flutter_test + mocktail");

    const prompt = buildTargetedAgentPrompt(file, "int charge() {\n  return 1;\n}\n", {
      linkedTestSnippets: [
        {
          path: "test/billing_test.dart",
          content: "import 'package:test/test.dart';\nvoid main() {}\n",
        },
      ],
    });
    expect(prompt).toContain("Flutter / Dart");
    expect(prompt).toContain("package:test");
    expect(prompt).toContain("```dart");
  });
});
