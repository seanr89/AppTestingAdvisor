# Changelog

All notable changes to **TestBrief** (formerly AppTestingAdvisor) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), organized by milestone and developer-experience additions.

## [Unreleased]

### Changed
* Renamed application branding from **AppTestingAdvisor** to **TestBrief** across the workbench UI, CLI, exported Markdown checklists, package metadata, and documentation ([#33](https://github.com/seanr89/AppTestingAdvisor/issues/33)). Kept `@ata/*` internal scope, `ata` CLI binary, `X-ATA-Token`/`ata_token` headers, and `~/.app-testing-advisor/workspaces.json` unchanged for backward compatibility.

### Added — Documentation & Agentic Support
* Added root `AGENTS.md`, `CHANGELOG.md`, refreshed root `README.md`, and per-package READMEs ([#22](https://github.com/seanr89/AppTestingAdvisor/issues/22)).

### Added — Developer Experience
* Added root `Makefile` with `help`, `check-tools`, `install`, `build-analyzer`, `build`, `run`, `demo`, `dev` (backend `4173` + Vite HMR `5173` with signal cleanup), `scan` (clean `stdout` piping), `lint`, `typecheck`, `test`, `check`, and `clean` targets ([#20](https://github.com/seanr89/AppTestingAdvisor/issues/20), PR [#21](https://github.com/seanr89/AppTestingAdvisor/pull/21)).

### Fixed
* Increased `e2e-benchmarks.test.ts` Vitest timeout from `5000ms` to `30_000ms` to prevent timeouts on slower `ubuntu-latest` CI runners (PR [#21](https://github.com/seanr89/AppTestingAdvisor/pull/21)).

---

## Milestone M3 — Test Execution, Scoped Mutation & Agent Export

### Added
* **Export & Headless CLI (`T15`, [#15](https://github.com/seanr89/AppTestingAdvisor/issues/15))**
  * `packages/core/src/exporters.ts`: GitHub-flavored Markdown review checklist (`formatMarkdownChecklist`), compact single-symbol coding-agent prompt builder (`buildTargetedAgentPrompt`, `< 4 KB` budget with framework hints and linked test snippets), and JSON formatter.
  * `POST /api/export` token-protected endpoint (`packages/server/src/export-handler.ts`).
  * Headless `ata scan [repo-path] [--diff] [--base <ref>] [--report <path>...] --format json|markdown [--fail-on-high-risk]` subcommand (`packages/cli/src/scan.ts`).
  * UI **Export Checklist** and **Copy Agent Prompt** actions with clipboard confirmation and `ExportPreviewModal` fallback.
* **Interactive Coverage Runner & SSE Streaming (`T16`, [#16](https://github.com/seanr89/AppTestingAdvisor/issues/16))**
  * `packages/core/src/runner.ts`: safe runner detection (`vitest`, `jest`, `c8`, `dotnet test`), shell-metacharacter-rejecting `parseCommandOverride`, `RunnerManager` (`spawn(..., { shell: false })`, concurrency lock, timeout, POSIX process-group cancellation, bounded replay ring buffer).
  * `POST /api/runs`, `GET /api/runs/:id/stream` (SSE), `POST /api/runs/:id/cancel`, and `GET /api/runs/:id` routes (`packages/server/src/run-routes.ts`) with auto-refresh on completion and graceful shutdown cleanup.
  * UI **Run Coverage Now** action and collapsible `RunnerDrawer` with live stdout/stderr streaming, elapsed timer, and cancel button.
* **On-Demand Single-File Mutation Audits (`T17`, [#17](https://github.com/seanr89/AppTestingAdvisor/issues/17))**
  * `packages/adapter-node-ts/src/stryker-adapter.ts` & `packages/adapter-dotnet/src/stryker-adapter.ts`: StrykerJS and Stryker.NET JSON report parsers, availability checks with exact install guidance, and scoped single-file runners (`shell: false`).
  * `POST /api/mutation-audit` (`packages/server/src/mutation-routes.ts`) merging surviving mutants into the active analysis, elevating symbol/file Risk Score, and emitting high-severity `surviving-mutant` advisories.
  * Inline `surviving-mutant` gutter markers (`original -> replacement`), advisory group, and wired **Run Mutation Audit** button in `@ata/ui`.
* **E2E Benchmarks, CI & Docs (`T18`, [#18](https://github.com/seanr89/AppTestingAdvisor/issues/18))**
  * `packages/server/src/__tests__/e2e-benchmarks.test.ts`: live compiled server + `@ata/ui/dist` + CLI verification across M1 parity, M2 top-3/zero-risk/zero-noise gates, and M3 exports/mutation/headless `ata scan`.
  * Added `dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo` step before `pnpm test` in `.github/workflows/ci.yml`.
  * Expanded root `README.md` with architecture, CLI, coverage format, Stryker, and adapter contribution guides.

---

## Milestone M2 — AST Inspection, Git Churn & Deterministic Advisories

### Added
* **TypeScript AST Extractor & Reconciler (`T10`, [#10](https://github.com/seanr89/AppTestingAdvisor/issues/10))**
  * Single-pass `ts.createSourceFile` AST extractor (functions, methods, classes, Express/Fastify/Hono/Next.js routes, cyclomatic complexity, `catch`/`throw`/`.catch()`/guards, branch spans) and Istanbul/LCOV coverage reconciler (220 files benchmarked in `< 100 ms`).
* **Batch Roslyn C# AST Analyzer & Reconciler (`T11`, [#11](https://github.com/seanr89/AppTestingAdvisor/issues/11))**
  * `tools/dotnet-ast-analyzer`: `net9.0` (`RollForward=Major`, `TreatWarningsAsErrors`) console app using pure `CSharpSyntaxTree.ParseText` over JSON stdin/stdout (500 files parsed in `~120 ms`).
  * `packages/adapter-dotnet/src/roslyn-bridge.ts` and `coverage-reconciler.ts` with Controller `[Http*]` & Minimal API `Map*` extraction and auto-property DTO detection.
* **Git Churn, Diff Mapper & Test Linker (`T12`, [#12](https://github.com/seanr89/AppTestingAdvisor/issues/12))**
  * `packages/core/src/git-service.ts`: 90-day commit churn (`git log`) and `-U0` unified diff hunk mapper (working tree + branch merge-base diffs, `execFile` with `shell: false`).
  * `packages/core/src/test-linker.ts`: naming-convention plus JS/TS & C# static import/symbol-reference test-to-source file linking.
* **Risk Score Ranking Engine & V1 Deterministic Rules (`T13`, [#13](https://github.com/seanr89/AppTestingAdvisor/issues/13))**
  * `packages/core/src/advisory-engine.ts`: decoupled symbol/file scoring and deterministic rules for `untested-error-path`, `partial-branch`, `zero-coverage-export`, `uncovered-diff-line`, and `surviving-mutant` with FNV-1a IDs and deduplication.
  * Wired T10, T11 (with graceful Roslyn fallback), and T13 into `packages/server/src/analyzer.ts`.
* **M2 Workbench UI (`T14`, [#14](https://github.com/seanr89/AppTestingAdvisor/issues/14))**
  * Default `riskScore` descending queue sorting with `Top Advisory`, `Max CC`, `Churn (90d)`, and `Stale` badges.
  * Accessible `RiskBreakdownPopover` displaying `gapFactor`, `complexityFactor`, `churnWeight`, and `visibilityWeight`.
  * **All Files vs. Git Diff Only** toggle and grouped `AdvisoryPanel` with click-to-line-range highlighting.

---

## Milestone M1 — Coverage Ingestion & Unified Workbench UI

### Added
* **Core Discovery, Exclusions, Path Rebasing & Staleness (`T4`, [#4](https://github.com/seanr89/AppTestingAdvisor/issues/4))**
  * Polyglot workspace detector (`package.json`, `tsconfig.json`, `*.sln`, `*.csproj`), noise-exclusion globs & barrel/DTO detectors, longest-suffix foreign/CI/Docker/Windows path rebaser, and `mtime`-based stale-report detection.
* **Node.js / TypeScript Coverage Parsers (`T5`, [#5](https://github.com/seanr89/AppTestingAdvisor/issues/5))**
  * Istanbul JSON (`coverage-final.json` with exact `branchMap` spans), LCOV (`lcov.info`), and zero-dep Cobertura XML parsers with `istanbul-json > lcov > cobertura-xml` priority resolution.
* **.NET Coverage Parsers & C# State-Machine Demangler (`T6`, [#6](https://github.com/seanr89/AppTestingAdvisor/issues/6))**
  * Zero-dep Cobertura XML and Coverlet JSON parsers, compiler-generated async/iterator/lambda state-machine demangler (`<MethodAsync>d__N`, `<>c__DisplayClass*`), and multi-project `.sln` report aggregator.
* **Localhost API Server & CLI Launcher (`T7`, [#7](https://github.com/seanr89/AppTestingAdvisor/issues/7))**
  * Zero-dep `node:http` server bound to `127.0.0.1` with `Host`/`Origin`/token security, path-traversal guards, recent-workspaces registry (`~/.app-testing-advisor/workspaces.json`), directory picker endpoint, and `ata [repo-path]` CLI launcher.
* **React Workbench UI & Split Source Inspector (`T8`–`T9`, [#8](https://github.com/seanr89/AppTestingAdvisor/issues/8), [#9](https://github.com/seanr89/AppTestingAdvisor/issues/9))**
  * React 19 + Vite 6 + Tailwind CSS v4 + TanStack Table workbench decoupled via `HttpTransportClient`.
  * Server-backed Workspace Picker modal, KPI strip, sortable/filterable Priority Queue, offline TS/JS/C#/JSON syntax highlighter, accessible line/branch gutter markers, stale warning banner, and `j`/`k`/`Escape` gap navigation.

---

## Milestone M0 — Workspace Foundation & Normalized Contract

### Added
* **Monorepo Foundation (`T1`, [#1](https://github.com/seanr89/AppTestingAdvisor/issues/1)):** `pnpm` workspace, strict ESM `tsconfig.base.json` (TS 5.9.3), Biome 2.6, Vitest 3, `.gitignore`, and GitHub Actions CI.
* **Normalized Analysis Model & Risk Math (`T2`, [#2](https://github.com/seanr89/AppTestingAdvisor/issues/2)):** `@ata/shared` Zod schemas, `TransportClient` contract, and unit-tested symbol-first log-damped `computeSymbolRisk` / `computeFileRisk`.
* **Polyglot Fixture Workspace (`T3`, [#3](https://github.com/seanr89/AppTestingAdvisor/issues/3)):** `fixtures/polyglot-sample` (`ts-app` + `dotnet-api`) with intentional blind spots, 100%-covered controls, excluded noise files, `golden-reports/`, `EXPECTED_GAPS.json`, and `regenerate-reports.sh`.

---

## Design & Planning
* Finalized architecture decisions (Local CLI + Browser Web Workbench, ingestion-first workflow, deterministic core + agent prompt exporter, localhost security guardrails) and created [docs/IMPLEMENTATION_ORDER.md](./docs/IMPLEMENTATION_ORDER.md).
* Initial design specification in [test-coverage-application-review-gui-design.md](./test-coverage-application-review-gui-design.md).
