# AppTestingAdvisor — Implementation Order & Ticket Roadmap

This document defines the dependency graph, execution waves, parallelization tracks, and verification gates for building **AppTestingAdvisor** as specified in [test-coverage-application-review-gui-design.md](../test-coverage-application-review-gui-design.md).

---

## 1. Milestones Overview

| Milestone | Name | Goal & Verification Gate |
| :--- | :--- | :--- |
| **M0** | **Workspace Foundation & Normalized Contract** | `pnpm` TypeScript monorepo, `@ata/shared` Zod schema & Risk Score math, and seeded polyglot fixture workspace (`ts-app` + `dotnet-api`). |
| **M1** | **Phase 1 — Coverage Ingestion & Unified Workbench UI** | Ingest Istanbul/LCOV/Cobertura/Coverlet reports (including C# async state-machine demangling & path rebasing) and inspect line/branch gaps in the browser workbench with 1:1 parity against native runners. |
| **M2** | **Phase 2 — AST Inspection, Git Churn & Deterministic Advisories** | Extract symbols/complexity/branches via TypeScript Compiler API & batch Roslyn `CSharpSyntaxTree`, compute 90-day Git churn & diff overlays, and surface 100% of seeded blind spots in the top 5 Risk Score results. |
| **M3** | **Phase 3 — Test Execution, Scoped Mutation & Agent Export** | Export Markdown checklists & targeted coding-agent prompts, run `ata scan` headlessly, stream live coverage runs over SSE, and detect surviving boundary mutants (`>=` vs `>`) via single-file StrykerJS / Stryker.NET runs. |

---

## 2. Dependency Graph (Execution DAG)

```mermaid
flowchart TD
    subgraph M0["M0: Foundation & Normalized Contract"]
        T1["T1: Monorepo, pnpm & CI Init"]
        T2["T2: @ata/shared Schema & Risk Score Math"]
        T3["T3: Seeded Polyglot Fixture Repo (TS + C#)"]
        T1 --> T2
        T1 --> T3
    end

    subgraph M1["M1: Phase 1 — Ingestion & Unified Workbench UI"]
        T4["T4: Workspace Detector, Path Rebaser & Stale Check"]
        T5["T5: Node/TS Coverage Parsers (Istanbul, LCOV, Cobertura)"]
        T6["T6: .NET Coverage Parsers + Async State-Machine Demangler"]
        T7["T7: Localhost API Server (127.0.0.1) & 'ata' CLI"]
        T8["T8: React Workbench Shell, Picker & Priority Queue"]
        T9["T9: Split Source Viewer & Partial-Branch Gutter"]
        T2 --> T4
        T3 --> T4
        T4 --> T5
        T4 --> T6
        T5 --> T7
        T6 --> T7
        T7 --> T8
        T8 --> T9
    end

    subgraph M2["M2: Phase 2 — AST, Git Churn & Deterministic Advisories"]
        T10["T10: TS Compiler AST Extractor & Branch Reconciler"]
        T11["T11: Batch Roslyn C# SyntaxTree CLI & Reconciler"]
        T12["T12: Git 90d Churn, Diff Mapper & Test File Linker"]
        T13["T13: Risk Score Engine & V1 Deterministic Rules"]
        T14["T14: UI Risk Breakdowns, Diff Filter & Advisory Panel"]
        T5 --> T10
        T6 --> T11
        T4 --> T12
        T10 --> T13
        T11 --> T13
        T12 --> T13
        T9 --> T14
        T13 --> T14
    end

    subgraph M3["M3: Phase 3 — Execution, Scoped Mutation & Export"]
        T15["T15: Markdown Export, Agent Prompt Builder & 'ata scan'"]
        T16["T16: Interactive Test Runner & SSE Log Streaming"]
        T17["T17: Single-File StrykerJS & Stryker.NET Audits"]
        T18["T18: E2E Benchmark Suite & Documentation"]
        T14 --> T15
        T7 --> T16
        T14 --> T16
        T13 --> T17
        T16 --> T17
        T15 --> T18
        T17 --> T18
    end
```

---

## 3. Recommended Execution Order & Parallel Waves

If executing **sequentially (single developer/agent)**, work strictly in numerical order `T1 → T18`.
If executing with **parallel contributors or subagents**, follow the 12 dependency waves below:

| Wave | Tickets to Execute | Parallelism Notes |
| :---: | :--- | :--- |
| **Wave 1** | **T1** | Bootstrap root `pnpm-workspace.yaml`, `tsconfig.base.json`, Vitest, and CI workflow. |
| **Wave 2** | **T2**, **T3** | Schema/math (`@ata/shared`) and seeded polyglot sample repo (`fixtures/polyglot-sample`) have zero mutual file overlap. |
| **Wave 3** | **T4** | Unlocks all ecosystem adapters and Git metadata services (`@ata/core` detector + path rebaser + stale check). |
| **Wave 4** | **T5**, **T6**, **T12** | Node/TS coverage parsers (**T5**), .NET coverage + C# state-machine demangler (**T6**), and Git churn/diff/test-linker (**T12**) run completely independently. |
| **Wave 5** | **T7**, **T10**, **T11** | While `@ata/server` + `@ata/cli` (**T7**) wire up Phase 1 ingestion endpoints, AST work for TypeScript (**T10**) and Roslyn C# (**T11**) can proceed in parallel. |
| **Wave 6** | **T8** | Build React + Vite Workbench Shell, `TransportClient`, server-backed Workspace Picker modal, and Priority Queue table. |
| **Wave 7** | **T9** | Build Split Source Code Inspector with line and partial-branch gutter markers (**completes Milestone M1**). |
| **Wave 8** | **T13** | Combine **T10**, **T11**, and **T12** outputs in `@ata/core` to compute symbol/file Risk Scores and V1 Deterministic Advisory Rules. |
| **Wave 9** | **T14** | Surface Risk Score breakdowns, **All Files vs. Git Diff Only** toggle, stale badges, and right-pane Advisory Checklist in `@ata/ui` (**completes Milestone M2**). |
| **Wave 10** | **T15**, **T16** | Markdown/Agent Prompt export + `ata scan` CLI (**T15**) runs in parallel with SSE child-process test runner orchestration (**T16**). |
| **Wave 11** | **T17** | Wire single-file StrykerJS and Stryker.NET runs into the runner orchestrator and parse surviving mutants into advisories. |
| **Wave 12** | **T18** | Final E2E accuracy benchmark assertions across all seeded blind spots, UI smoke tests, and user/contributor docs (**completes Milestone M3**). |

---

## 4. Detailed Ticket Specifications

1. **T1 — Initialize `pnpm` TypeScript monorepo, shared tsconfig, Vitest, and GitHub Actions CI** (`M0`, `area:core`, `priority:p0`)
   * Configure `pnpm-workspace.yaml` (`packages/*`), strict `tsconfig.base.json`, ESLint/Prettier or Biome, root Vitest workspace runner, and `.github/workflows/ci.yml` with Node 24 + .NET SDK setup.
2. **T2 — Define Normalized Analysis Model Zod schema, TypeScript contracts, and Risk Score math (`@ata/shared`)** (`M0`, `area:core`, `priority:p0`)
   * Implement Zod validators & TS interfaces for `WorkspaceAnalysis`, `FileAnalysisRecord`, `SymbolRecord`, `BranchSpan`, `AdvisoryItem`, and `TransportClient` payloads, plus 100%-unit-tested symbol-first log-damped Risk Score functions.
3. **T3 — Build seeded polyglot fixture workspace (`ts-app` + `dotnet-api`) with intentional testing blind spots & golden coverage artifacts** (`M0`, `area:testing-fixtures`, `priority:p0`)
   * Seed a miniature Node/TS service (Vitest) and .NET Web API (xUnit + Coverlet) containing intentional untested `catch` blocks, partial `??`/ternary branches, zero-coverage exported endpoints, an off-by-one `>= 18` boundary bug, and excluded noise files (`*.d.ts`, `Migrations/`, `*.Designer.cs`), plus committed golden Istanbul/LCOV/Cobertura artifacts.
4. **T4 — Implement Workspace Detector, default noise exclusions, coverage path rebaser, and stale-report detector (`@ata/core`)** (`M1`, `area:core`, `priority:p0`)
   * Discover `package.json`/`tsconfig.json`/`*.sln`/`*.csproj` projects in polyglot monorepos, apply ecosystem noise-exclusion globs, rebase Docker/CI report prefixes to local workspace paths, and flag `isCoverageStale` when source `mtime` exceeds report `mtime`.
5. **T5 — Implement Node/TypeScript coverage ingestion parsers for Istanbul JSON, LCOV, and Cobertura XML (`@ata/adapter-node-ts`)** (`M1`, `area:adapter-ts`, `priority:p0`)
   * Parse `coverage-final.json` (preserving exact `branchMap` locations and hit counts), `lcov.info`, and Cobertura XML into normalized `FileAnalysisRecord` coverage maps.
6. **T6 — Implement .NET Cobertura XML & Coverlet JSON parsers with C# async/lambda state-machine demangling (`@ata/adapter-dotnet`)** (`M1`, `area:adapter-dotnet`, `priority:p0`)
   * Parse Coverlet Cobertura XML & JSON reports and fold compiler-generated C# classes (`<MethodAsync>d__N`, `<>c__DisplayClass*`) back into their parent C# method line/branch spans.
7. **T7 — Build `127.0.0.1` HTTP server with Origin/token security, recent-workspaces store, and `ata` CLI launcher (`@ata/server`, `@ata/cli`)** (`M1`, `area:server-cli`, `priority:p0`)
   * Bind strictly to `127.0.0.1`, enforce `Origin` + session token checks, expose workspace scan/file/directory-picker endpoints backed by `~/.app-testing-advisor/workspaces.json`, and launch the browser via `ata [path]`.
8. **T8 — Scaffold `@ata/ui` React + Vite workbench with `TransportClient`, Workspace Picker modal, and Priority Queue table** (`M1`, `area:ui`, `priority:p0`)
   * Build the top Workspace Bar, server-backed Folder Picker & Recent Projects modal, summary KPI strip, and sortable TanStack Table listing analyzed files/symbols with ecosystem badges and branch coverage metrics.
9. **T9 — Build Split Source Viewer with syntax highlighting and covered/uncovered/partial-branch gutter decorations** (`M1`, `area:ui`, `priority:p0`)
   * Render read-only syntax-highlighted source files with line hit markers, inline partial-branch indicators explaining which branch side missed, and stale-coverage warning banners.
10. **T10 — Implement TypeScript Compiler API AST symbol, complexity, error-path, and branch-node extractor + coverage reconciler** (`M2`, `area:adapter-ts`, `priority:p1`)
    * Use `ts.createSourceFile` to extract exported functions/classes/route handlers, cyclomatic complexity, `try/catch`/`throw`/`.catch()` blocks, guard clauses, and `?:`/`&&`/`||`/`??`/`?.` spans, reconciling each against ingested branch coverage.
11. **T11 — Build batch Roslyn `CSharpSyntaxTree` CLI helper (`tools/dotnet-ast-analyzer`) and .NET AST-to-coverage reconciler** (`M2`, `area:adapter-dotnet`, `priority:p1`)
    * Build a fast batch C# syntax parser (`Microsoft.CodeAnalysis.CSharp`, `RollForward=Major`, JSON stdin/stdout) extracting public methods, Controller/Minimal API routes, cyclomatic complexity, `catch`/`throw` blocks, `switch` expressions/patterns, and `??`/`?.` branches, reconciled against demangled .NET coverage.
12. **T12 — Implement Git 90-day churn service, working-tree/branch diff line mapper, and Test-to-Source file linker** (`M2`, `area:core`, `priority:p1`)
    * Extract 90-day commit counts via `git log`, parse uncommitted & branch `git diff` hunk line ranges, and map source files to unit/integration test files via naming conventions + lightweight import/symbol reference scanning.
13. **T13 — Implement Risk Score ranking engine and V1 Deterministic Advisory Rules** (`M2`, `area:core`, `priority:p1`)
    * Score symbols and files using `@ata/shared` Risk Score math and generate structured advisories for `untested-error-path`, `partial-branch`, `zero-coverage-export`, and `uncovered-diff-line`.
14. **T14 — Integrate Risk Score tooltips, All Files vs. Git Diff Only toggle, stale-coverage badges, and grouped Advisory Panel in `@ata/ui`** (`M2`, `area:ui`, `priority:p1`)
    * Connect Priority Queue sorting to Risk Score (with transparent factor breakdown hover cards), wire up **Git Diff Only** filtering, and build the right-hand grouped Advisory Checklist with click-to-line navigation and linked test file shortcuts.
15. **T15 — Add Markdown Review Checklist exporter, Targeted Coding Agent Prompt builder, and headless `ata scan --format json|markdown`** (`M3`, `area:core`, `priority:p1`)
    * Generate copyable Markdown checklists and tight single-symbol agent prompts (target function source + missed branch/mutant metadata + 1–2 linked test examples) in both UI and headless CLI modes.
16. **T16 — Implement interactive "Run Coverage Now" test runner execution with SSE live log streaming & cancellation** (`M3`, `area:server-cli`, `priority:p2`)
    * Execute native ecosystem coverage commands (`vitest`/`jest`/`c8`, `dotnet test --collect:"XPlat Code Coverage"`) via `spawn(..., { shell: false })`, stream stdout/stderr to the UI via Server-Sent Events, support cancellation, and auto-refresh analysis on completion.
17. **T17 — Add on-demand single-file StrykerJS and Stryker.NET mutation runs and `surviving-mutant` advisories** (`M3`, `area:core`, `priority:p2`)
    * Trigger scoped single-file mutation runs (`npx stryker run -m <file>` / `dotnet stryker --mutate <file>`), ingest Stryker JSON reports, elevate Risk Score on surviving mutants, and render inline boundary-assertion advisories.
18. **T18 — End-to-end verification suite against seeded polyglot blind spots, CLI/UI smoke tests, and contributor documentation** (`M3`, `area:testing-fixtures`, `priority:p1`)
    * Automate M1–M3 verification gates against `fixtures/polyglot-sample`, add Playwright UI smoke tests, and document setup, usage, and custom adapter authoring.

---

## 5. GitHub Issue Backlog Index

* **Master Tracking Issue:** [#19 — [Roadmap] Master Implementation Order & Milestone Tracking Checklist](https://github.com/seanr89/AppTestingAdvisor/issues/19)

| Key | Wave | Milestone | GitHub Issue |
| :---: | :---: | :---: | :--- |
| **T1** | Wave 1 | M0 | [#1 — [M0 / T1] Initialize pnpm TypeScript monorepo, shared build tooling, and GitHub Actions CI](https://github.com/seanr89/AppTestingAdvisor/issues/1) |
| **T2** | Wave 2 | M0 | [#2 — [M0 / T2] Define Normalized Analysis Model Zod schema, TypeScript contracts, and Risk Score math (@ata/shared)](https://github.com/seanr89/AppTestingAdvisor/issues/2) |
| **T3** | Wave 2 | M0 | [#3 — [M0 / T3] Create seeded polyglot fixture workspace (ts-app + dotnet-api) with intentional blind spots & golden reports](https://github.com/seanr89/AppTestingAdvisor/issues/3) |
| **T4** | Wave 3 | M1 | [#4 — [M1 / T4] Implement Workspace Detector, noise-exclusion engine, coverage path rebaser, and stale-report detector (@ata/core)](https://github.com/seanr89/AppTestingAdvisor/issues/4) |
| **T5** | Wave 4 | M1 | [#5 — [M1 / T5] Implement Node/TypeScript coverage ingestion parsers (Istanbul JSON, LCOV, Cobertura XML)](https://github.com/seanr89/AppTestingAdvisor/issues/5) |
| **T6** | Wave 4 | M1 | [#6 — [M1 / T6] Implement .NET Cobertura XML & Coverlet JSON parsers with C# async/lambda state-machine demangling](https://github.com/seanr89/AppTestingAdvisor/issues/6) |
| **T7** | Wave 5 | M1 | [#7 — [M1 / T7] Build localhost API server (127.0.0.1 + Origin/token guard), recent-workspaces store, and ata CLI launcher](https://github.com/seanr89/AppTestingAdvisor/issues/7) |
| **T8** | Wave 6 | M1 | [#8 — [M1 / T8] Build React + Vite Workbench shell, TransportClient, Workspace Picker modal, and Priority Queue table (@ata/ui)](https://github.com/seanr89/AppTestingAdvisor/issues/8) |
| **T9** | Wave 7 | M1 | [#9 — [M1 / T9] Build Split Source Code & Coverage Inspector with line and partial-branch gutter decorations](https://github.com/seanr89/AppTestingAdvisor/issues/9) |
| **T10** | Wave 5-7 | M2 | [#10 — [M2 / T10] Implement TypeScript Compiler API AST extractor (symbols, complexity, error paths, branches) & coverage reconciler](https://github.com/seanr89/AppTestingAdvisor/issues/10) |
| **T11** | Wave 5-7 | M2 | [#11 — [M2 / T11] Build batch Roslyn CSharpSyntaxTree CLI helper (tools/dotnet-ast-analyzer) and .NET AST-to-coverage reconciler](https://github.com/seanr89/AppTestingAdvisor/issues/11) |
| **T12** | Wave 4-7 | M2 | [#12 — [M2 / T12] Implement Git 90-day churn service, working-tree/branch diff line mapper, and Test-to-Source file linker](https://github.com/seanr89/AppTestingAdvisor/issues/12) |
| **T13** | Wave 8 | M2 | [#13 — [M2 / T13] Implement Risk Score ranking engine and V1 Deterministic Advisory Rules (@ata/core)](https://github.com/seanr89/AppTestingAdvisor/issues/13) |
| **T14** | Wave 9 | M2 | [#14 — [M2 / T14] Integrate Risk Score breakdowns, Git Diff filter mode, and grouped Advisory Panel into Workbench UI (@ata/ui)](https://github.com/seanr89/AppTestingAdvisor/issues/14) |
| **T15** | Wave 10 | M3 | [#15 — [M3 / T15] Implement Markdown Review Checklist exporter, Targeted Coding Agent Prompt builder, and headless ata scan CLI](https://github.com/seanr89/AppTestingAdvisor/issues/15) |
| **T16** | Wave 10 | M3 | [#16 — [M3 / T16] Add interactive "Run Coverage Now" test runner orchestration with SSE live log streaming & cancellation](https://github.com/seanr89/AppTestingAdvisor/issues/16) |
| **T17** | Wave 11 | M3 | [#17 — [M3 / T17] Implement on-demand single-file mutation audits (StrykerJS & Stryker.NET) and surviving-mutant advisories](https://github.com/seanr89/AppTestingAdvisor/issues/17) |
| **T18** | Wave 12 | M3 | [#18 — [M3 / T18] End-to-end benchmark verification suite, Playwright UI smoke tests, and user/adapter documentation](https://github.com/seanr89/AppTestingAdvisor/issues/18) |
