# Supported Coverage Formats & Normalization

TestBrief ingests coverage reports from **Node.js / TypeScript**, **.NET (C#)**, and **Flutter / Dart** repositories and normalizes them into a unified model for AST reconciliation, Risk Score ranking, and advisory generation.

## Ecosystem & Format Matrix

| Ecosystem | Adapter | Format | Typical Report File | Priority / Capabilities |
| :--- | :--- | :--- | :--- | :--- |
| **Node.js / TypeScript** | `@ata/adapter-node-ts` | **Istanbul JSON** | `coverage-final.json` | Priority **3** (highest) — preserves exact `branchMap` line/column spans and branch kinds. |
| **Node.js / TypeScript** | `@ata/adapter-node-ts` | **LCOV** | `lcov.info` | Priority **2** — `SF`, `DA`, `BRDA`, `FN`, `FNDA`, `end_of_record`. |
| **Node.js / TypeScript** | `@ata/adapter-node-ts` | **Cobertura XML** | `cobertura-coverage.xml` | Priority **1** — zero-dependency XML parsing. |
| **.NET (C#)** | `@ata/adapter-dotnet` + `tools/dotnet-ast-analyzer` | **Cobertura XML** | `coverage.cobertura.xml` | Multi-project `.sln` and mixed-format aggregation (`<sources>`, `<class>`, `<methods>`, `<lines>`, `<conditions>`). |
| **.NET (C#)** | `@ata/adapter-dotnet` + `tools/dotnet-ast-analyzer` | **Coverlet JSON** | `coverage.json` | Multi-project `.sln` and mixed-format aggregation with line and branch hits. |
| **Flutter / Dart** | `@ata/adapter-dart` | **LCOV** | `coverage/lcov.info` | Optional `flutter`/`dart` SDK probe — static AST extraction and `lcov.info` ingestion work even when neither SDK is on `PATH`. |

### Precedence (Node.js / TypeScript)

When multiple reports cover the same file in a Node.js / TypeScript workspace or monorepo, `@ata/adapter-node-ts` resolves conflicts using:

```text
istanbul-json (3) > lcov (2) > cobertura-xml (1)
```

`istanbul-json` wins whenever available because it preserves exact `branchMap` column spans and branch kinds. Same-priority reports (e.g., sharded test runs) merge hits across matching lines and branches.

## Report Discovery

TestBrief discovers coverage reports in two ways:

* **Auto-discovery** — Recursively scans `coverage/` and `TestResults/` directories in the workspace (skipping HTML sub-reports such as `lcov-report/` and `html/`).
* **Explicit `--report` flag** — Accepts a file, directory, or trailing `dir/*` glob (repeatable). Relative `--report` paths resolve relative to `[repo-path]`; pass either a repo-relative path (e.g., `golden-reports`) or an absolute path.

See the [CLI & `Makefile` Reference](./cli.md) for all `--report` examples.

## Generating Coverage Reports

### Node.js / TypeScript

```bash
# Istanbul JSON (preferred for exact branch column spans) or LCOV
npx vitest run --coverage   # or: jest --coverage / c8 npm test
```

### .NET (C#)

```bash
dotnet test --collect:"XPlat Code Coverage"
```

`TestResults/**/coverage.cobertura.xml` and `coverage.json` reports are auto-discovered when you launch TestBrief against the repo.

### Flutter / Dart

```bash
# Flutter project
flutter test --coverage

# Pure Dart project (using package:coverage)
dart test --coverage=coverage
```

TestBrief ingests `coverage/lcov.info` and runs static Dart AST extraction even if `flutter` or `dart` is not installed on `PATH`. Installing the SDK enables running tests and `flutter analyze` / `dart analyze` directly from TestBrief.

## Normalization Features

* **C# Async & Lambda State-Machine Demangling** — Compiler-generated classes (`<MethodAsync>d__N`, `<>c__DisplayClass*`), lambdas, and local functions are folded back into their declaring C# method line and branch spans so async `catch` blocks and closures attribute accurately without double-counting.
* **Coverage Path Rebasing** — Maps CI/Docker container and Windows build prefixes (e.g., `/workspace/...`, `C:\build\...`) back to local repository-relative POSIX paths.
* **Stale Report Detection** — Flags files whose source `mtime` exceeds their coverage report `mtime` with prominent warnings in both the Priority Queue and Source Inspector.
* **Multi-Project Aggregation** — Combines sharded Node/TS reports and multi-project `.sln` .NET coverage artifacts into a unified file map.

## Noise Exclusions

Default noise-exclusion globs (defined in [`packages/core/src/exclusions.ts`](../packages/core/src/exclusions.ts)) keep rankings focused on real application logic:

| Ecosystem | Default Excluded Globs | Heuristics |
| :--- | :--- | :--- |
| **Node.js / TypeScript** | `**/*.d.ts`, `**/dist/**`, `**/build/**`, `**/node_modules/**`, `**/*.generated.*`, `**/__generated__/**` | Barrel re-export files (`index.{ts,tsx,js,jsx,mts,cts}`) |
| **.NET (C#)** | `**/Migrations/**`, `**/*.Designer.cs`, `**/*.g.cs`, `**/*.g.i.cs`, `**/obj/**`, `**/bin/**` | Auto-property DTO / record files (`.cs`) |
| **Flutter / Dart** | `**/*.g.dart`, `**/*.freezed.dart`, `**/*.mocks.dart`, `**/*.gr.dart`, `**/*.config.dart`, `**/*.pb.dart`, `**/*.pbenum.dart`, `**/*.pbjson.dart`, `**/*.pbserver.dart`, `**/.dart_tool/**`, `**/build/**`, `**/.fvm/**`, `**/ephemeral/**` | — |

## Optional Mutation Audits (StrykerJS & Stryker.NET)

Deterministic coverage analysis cannot catch 100%-covered boundary bugs (such as `age >= 18` tested only with `age = 25`). You can run on-demand, single-file mutation audits directly from the Advisory Panel's **Run Mutation Audit** button (or via `POST /api/mutation-audit`).

Mutation tooling is **optional**. When missing, the workbench displays a non-fatal setup notice with the exact install command:

### Node.js / TypeScript (StrykerJS)

```bash
pnpm add -D @stryker-mutator/core @stryker-mutator/vitest-runner
```

### .NET / C# (Stryker.NET)

```bash
# Global install
dotnet tool install -g dotnet-stryker

# Or local repository tool manifest
dotnet new tool-manifest && dotnet tool install dotnet-stryker
```

When surviving or uncovered mutants are returned, TestBrief adds inline gutter markers, elevates the file and symbol Risk Score, and surfaces a high-severity `surviving-mutant` advisory.

## Troubleshooting

* **`.NET` AST symbols missing or warning shown** — Ensure the .NET 9 or 10 SDK is installed and run `make build-analyzer`. The server gracefully falls back to coverage-only records if `DotNetAstAnalyzer.dll` is unavailable.
* **`0 files` returned with `--report`** — Relative `--report` paths resolve relative to `[repo-path]`; pass either a repo-relative path (e.g., `golden-reports`) or an absolute path.
* **Stale coverage warning banner** — Source files were modified after the coverage report timestamp. Click **Run Coverage Now** in the workbench (see [Live Coverage Runner](./guides/live-coverage-runner.md)) or re-run your test suite to refresh.
* **Expandable analysis warnings & report diagnostics** — Open the warnings/diagnostics popover in the workbench header to inspect non-fatal parser warnings, skipped or unmatched report paths, and SDK availability hints.
* **Missing `flutter` / `dart` SDK on `PATH`** — Coverage ingestion from existing `lcov.info` files and static AST extraction continue to work. Install Flutter (`https://docs.flutter.dev/get-started/install`) or Dart (`https://dart.dev/get-dart`) to enable running tests and static analysis commands from the workbench.

## Related Docs

* [Back to TestBrief README](../README.md)
* [CLI & `Makefile` Reference](./cli.md)
* [Priority Queue & Risk Score Breakdown](./guides/priority-queue-and-risk-score.md)
* [Split Source Inspector & Grouped Advisory Panel](./guides/source-inspector-and-advisories.md)
