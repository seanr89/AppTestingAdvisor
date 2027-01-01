# TestBrief

A local-first engineering workbench (CLI + Browser Web GUI) that reviews **Node.js / TypeScript**, **.NET (C#)**, and **Flutter / Dart** applications, identifies high-risk testing blind spots (untested error paths, partial branches, zero-coverage entry points, and surviving boundary mutants), and generates actionable test advisories and targeted coding-agent prompts.

![TestBrief Priority Queue workbench displaying polyglot Node.js/TypeScript and .NET coverage KPIs, stale-report badges, and risk-ranked files](./docs/images/workbench-overview.png)

## Architecture Overview

TestBrief runs entirely on your machine with zero cloud dependencies:

* **Local CLI (`@ata/cli`) & HTTP/SSE Server (`@ata/server`)** — Binds strictly to `127.0.0.1` with `Host`/`Origin` verification, per-session CSRF token guards (`X-ATA-Token` / `<meta name="ata-token">`), and safe workspace-bound file reads. Exposes REST APIs, Server-Sent Events (SSE) for live test runner logs, and serves the built React workbench.
* **Browser Web Workbench (`@ata/ui`)** — React + Vite single-page workbench providing a Priority Queue, **All Files vs. Git Diff Only** filtering, transparent Risk Score breakdown popovers, syntax-highlighted split Source Inspector with partial-branch & surviving-mutant gutters, grouped Advisory Panel, Markdown checklist export, **Copy Agent Prompt**, live **Run Coverage Now** drawer, and on-demand **Run Mutation Audit**.
* **`TransportClient` Boundary (`@ata/shared`)** — All UI components communicate strictly through `TransportClient` (implemented today over localhost HTTP/SSE in `HttpTransportClient`, keeping the UI decoupled for alternative hosts such as Tauri).
* **Analysis Core (`@ata/core`)** — Workspace detection, ecosystem noise exclusions, coverage path rebasing, stale-report detection, 90-day Git churn & diff mapping, test-to-source file linking, symbol-first log-damped Risk Score ranking, V1 deterministic advisory rules, Markdown/prompt exporters, and safe child-process runner orchestration.
* **Polyglot Ecosystem Adapters**
  * **Node.js / TypeScript (`@ata/adapter-node-ts`)** — Istanbul JSON, LCOV, and Cobertura XML parsers + TypeScript Compiler API (`ts.createSourceFile`) AST extractor + StrykerJS mutation adapter.
  * **.NET / C# (`@ata/adapter-dotnet` + `tools/dotnet-ast-analyzer`)** — Cobertura XML & Coverlet JSON parsers with C# async/lambda state-machine demangling + batch Roslyn `CSharpSyntaxTree` CLI helper + Stryker.NET mutation adapter.
  * **Flutter / Dart (`@ata/adapter-dart`)** — LCOV (`coverage/lcov.info`) parser + Dart AST extractor + optional `flutter`/`dart` SDK probe.

### Package Map

| Package / Directory | Purpose |
| :--- | :--- |
| `packages/shared` | Zod Normalized Analysis Model schema, `TransportClient` types, Risk Score math |
| `packages/core` | Detector, exclusions, path rebaser, staleness, Git churn/diff, test linker, advisory rules, exporters, runner |
| [`packages/adapter-node-ts`](./packages/adapter-node-ts/README.md) | Node/TS coverage parsers, TS AST extractor & reconciler, StrykerJS adapter |
| [`packages/adapter-dotnet`](./packages/adapter-dotnet/README.md) | .NET coverage parsers, C# state-machine demangler, Roslyn bridge & reconciler, Stryker.NET adapter |
| `packages/adapter-dart` | Flutter/Dart LCOV parser, AST extractor & reconciler, optional SDK probe |
| [`packages/server`](./packages/server/README.md) | Localhost `127.0.0.1` HTTP/SSE API server & security middleware |
| [`packages/cli`](./packages/cli/README.md) | `ata` workbench launcher & headless `ata scan` CLI |
| [`packages/ui`](./packages/ui/README.md) | React 19 + Vite + Tailwind v4 browser workbench UI |
| [`tools/dotnet-ast-analyzer`](./tools/dotnet-ast-analyzer/README.md) | Batch Roslyn `CSharpSyntaxTree` CLI helper (`net9.0`, `RollForward=Major`) |
| [`fixtures/polyglot-sample`](./fixtures/polyglot-sample/README.md) | Seeded `ts-app` + `dotnet-api` fixture workspace with golden reports & `EXPECTED_GAPS.json` |
| `fixtures/dart-sample` | Seeded Dart fixture workspace with `coverage/lcov.info` and generated `*.g.dart` exclusion example |

## Quickstart

**Prerequisites:** Node.js `24+`, pnpm `9+`, and .NET SDK `9.0` or `10.0`.

```bash
make install                                           # pnpm install + dotnet restore
make build                                             # Build Roslyn analyzer, TS packages, and Vite UI dist
make demo                                              # Launch workbench on fixtures/polyglot-sample
make run REPO=/path/to/repo REPORT=/abs/path/coverage  # Launch against any local repository
make scan REPO=fixtures/polyglot-sample FORMAT=markdown # Headless scan (zero HTTP server)
make check                                             # Build analyzer + lint + typecheck + test
```

See the **[CLI & `Makefile` Reference](./docs/cli.md)** for full `ata` / `ata scan` flags, all `Makefile` targets and variables, and local dev troubleshooting.

## Workbench Walkthrough

Explore each step of the TestBrief workflow in the dedicated guides:

1. **[Priority Queue & Risk Score Breakdown](./docs/guides/priority-queue-and-risk-score.md)** — Risk-ranked triage, **All Files vs. Git Diff Only**, stale-report badges, report diagnostics, and exact Risk Score math.
2. **[Split Source Inspector & Grouped Advisory Panel](./docs/guides/source-inspector-and-advisories.md)** — Offline syntax highlighting, partial-branch & surviving-mutant gutters, `j`/`k` gap navigation, and linked test files.
3. **[Targeted Coding-Agent Prompt Export](./docs/guides/export-and-agent-prompts.md)** — Scoped Markdown prompts, checklists, Export Preview modal, and headless `ata scan` equivalents.
4. **[Live Coverage Runner (SSE)](./docs/guides/live-coverage-runner.md)** — Executing detected test commands safely with live SSE streaming and automatic refresh.

## Documentation

| Document | Contents |
| :--- | :--- |
| **[CLI & `Makefile` Reference](./docs/cli.md)** | `ata` launcher, headless `ata scan`, `Makefile` targets/variables, and CLI troubleshooting |
| **[Supported Coverage & Normalization](./docs/supported-coverage.md)** | Node/TS, .NET, and Flutter/Dart formats, precedence, setup commands, exclusions, optional Stryker mutation audits, and coverage troubleshooting |
| **[CONTRIBUTING.md](./CONTRIBUTING.md)** | Local setup, `make check` verification gates, invariants, PR workflow, and adding a new ecosystem adapter |
| **[AGENTS.md](./AGENTS.md)** | Repository map, architectural/security invariants, commands, and workflows for AI coding agents |
| **[CHANGELOG.md](./CHANGELOG.md)** | Milestone-by-milestone history across `M0`–`M3` and DX updates |
| **[Architecture & Design Specification](./test-coverage-application-review-gui-design.md)** | Core assumptions, shell architecture, Normalized Analysis Model, adapters, Risk Score math, and V1–V2 advisory rules |
| **[Implementation Order & Ticket Roadmap](./docs/IMPLEMENTATION_ORDER.md)** | Milestone gates (`M0`–`M3`), Mermaid dependency DAG, parallel execution waves, and tickets `T1`–`T18` |
