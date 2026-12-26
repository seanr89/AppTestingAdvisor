# Test Coverage & Application Review GUI — Design Document

## 1. Overview & Core Assumptions

This document outlines the architecture and design for a local-first GUI tool that reviews applications, identifies meaningful testing gaps, and advises on where coverage can be extended or strengthened. The initial scope targets **Node.js / TypeScript** and **.NET (C#)** projects, including polyglot monorepos.

To keep the initial version (V1) lean and practical, this design starts from three core assumptions:

1. **Local-First Execution:** The tool runs locally against repositories on disk.
2. **Wrap Native Runners:** It ingests outputs from (or invokes) existing ecosystem test and coverage runners rather than building custom instrumentation engines.
3. **Actionable Gaps Over Vanity Metrics:** It prioritizes high-risk testing blind spots (missing branches, untested error paths, and weak assertions) over chasing 100% raw line coverage.

---

## 2. Key Architectural Tradeoffs

Before committing to implementation details, four foundational decisions shape the stack:

| Decision | Simpler Option (Recommended for V1) | Heavier Alternative | Tradeoff |
| :--- | :--- | :--- | :--- |
| **GUI Delivery Shell** | Local web server + browser UI (e.g., React/Vite frontend served by a local Node/Bun CLI binary) | Native desktop shell (Tauri or Electron) | A local web UI avoids OS packaging/signing overhead and runs identically on macOS/Linux/Windows; Tauri/Electron adds native file pickers and taskbar presence later if needed. |
| **Data Ingestion** | Ingest existing coverage artifacts (LCOV, Cobertura XML, JSON) plus optional "Run Tests" button | Built-in test runner orchestration only | Supporting report ingestion first makes the tool instantly usable on complex repos with custom test scripts or Dockerized dependencies. |
| **Advisory Engine** | Deterministic rules (branch gaps + complexity + Git churn + AST checks) | LLM-first analysis across the codebase | Deterministic heuristics are fast, free, offline, and repeatable; an LLM layer works best as an *opt-in* second step scoped only to flagged functions. |
| **Assertion Quality** | Line & branch coverage first; optional on-demand mutation runs | Always-on mutation testing | Mutation testing catches weak assertions that coverage misses, but running it across an entire repo is too slow for an interactive review loop. |

---

## 3. Core Architecture

Rather than building separate review pipelines for Node/TypeScript and .NET, ecosystem differences are isolated behind thin **Adapters** that emit a single normalized project model.

```text
[ Local Repo / Workspace ]
          │
          ▼
┌──────────────────────────────┐
│     Workspace Detector       │  ← Finds package.json, tsconfig.json, *.sln, *.csproj
└──────────────┬───────────────┘
               │
       ┌───────┴───────┐
       ▼               ▼
┌─────────────┐ ┌─────────────┐
│ Node / TS   │ │ .NET (C#)   │   ← Thin Ecosystem Adapters (parse reports + AST)
│ Adapter     │ │ Adapter     │
└──────┬──────┘ └──────┬──────┘
       └───────┬───────┘
               ▼
┌──────────────────────────────┐
│   Normalized Analysis Model  │  ← Unified JSON: Files, Symbols, Branches, Churn, Gaps
└──────────────┬───────────────┘
               │
               ▼
┌──────────────────────────────┐
│   Advisory & Ranking Engine  │  ← Risk scoring, heuristic rules, optional Stryker/LLM
└──────────────┬───────────────┘
               │
               ▼
┌──────────────────────────────┐
│         Local GUI            │  ← Workspace overview, risk queue, split code inspector
└──────────────────────────────┘
```

### Normalized Data Contract (Minimum Viable Schema)

Every adapter outputs the same per-file record so the GUI and Advisory Engine remain completely language-agnostic:

* **File Metadata:** Path (rebased from container/CI prefixes to workspace-relative paths), ecosystem (`node-ts` | `dotnet`), Git churn count (commits in last 30–90 days), whether the file is in the current Git diff, and `isCoverageStale` (whether the source file was modified after the ingested coverage report was generated).
* **Symbols (Functions / Methods / Endpoints):** Name, start/end lines, visibility (`public`/`exported` vs `private`), cyclomatic complexity, parameters, and symbol-level risk breakdown.
* **Coverage Map:** Executed lines, uncovered lines, and **partial branches** (reconciled to AST branch spans so compound single-line conditions like `a?.b && c ?? d` report which path missed).
* **Linked Test Files:** Mapping to sibling/matching test files (`*.spec.ts`, `*.test.ts`, `*Tests.cs`) augmented by static import/symbol-reference scanning so integration test suites are also linked.
* **Advisories:** Structured findings with severity, category (`untested-branch`, `untested-error-path`, `boundary-risk`, `surviving-mutant`, `zero-coverage-export`, `uncovered-diff-line`), line range, and a short remediation hint.

---

## 4. Ecosystem Adapters: Node/TypeScript & .NET

Both ecosystems have mature coverage formats and AST tooling. The adapter's job is purely to invoke or read them and normalize the output.

| Layer | Node.js / TypeScript | .NET (C#) |
| :--- | :--- | :--- |
| **Coverage Formats to Ingest** | Istanbul JSON (`coverage-final.json` — preferred for exact `branchMap` column spans), LCOV (`lcov.info`), or Cobertura XML from Jest, Vitest, or `c8` (V8 native coverage) | Cobertura XML (`coverage.cobertura.xml`) or Coverlet JSON (`coverlet.collector`, `coverlet.MTP`, `dotnet-coverage`) with **C# compiler state-machine demangling** (`<MethodAsync>d__N` and `<>c__DisplayClass` folded back into parent methods) |
| **AST & Static Inspection** | TypeScript Compiler API (`ts.createSourceFile` syntax pass) to extract exported functions, route handlers, `try/catch` blocks, optional chaining, and branch complexity | Batch Roslyn CLI helper (`CSharpSyntaxTree.ParseText` over stdin file batches — zero MSBuild restore required, `RollForward=Major`) to parse `.cs` syntax trees, public methods, Minimal API/Controller routes, pattern matching, and exception handlers |
| **Targeted Mutation Testing (Optional)** | StrykerJS (`npx stryker run -m <file>`) reading its JSON report to surface surviving mutants | Stryker.NET (`dotnet stryker --mutate <file>`) reading its JSON report for surviving mutants |
| **Noise Exclusions (Defaults)** | `*.d.ts`, `dist/`, barrel `index.ts` re-exports, generated GraphQL/OpenAPI types | `Migrations/`, `*.Designer.cs`, `obj/`, `bin/`, simple auto-property DTOs/records |

---

## 5. Gap Detection & Advisory Engine

Raw line coverage hides serious blind spots: TypeScript code using optional chaining (`?.`), nullish coalescing (`??`), and early returns can report high line coverage while leaving half its branches untested. Similarly, tests that execute code without checking boundary values (`>=` vs `>`) still hit 100% line coverage.

### 5.1 Risk-Based Prioritization

Rank every symbol first—and then roll up to the file level—using a transparent, log-damped **Risk Score** instead of sorting by raw line coverage percentage.

If a symbol $s$ has **0 uncovered lines, 0 uncovered branches, and 0 surviving mutants**, its risk is strictly $\text{SymbolRisk}(s) = 0$ (so thoroughly tested complex code never pollutes the triage queue). Otherwise:

$$
\text{GapFactor}(s) = \text{UncoveredBranches}(s) + 0.5 \cdot \mathbb{I}(\text{UncoveredLines}(s) > 0) + 2.0 \cdot \mathbb{I}(\text{IsZeroCoveragePublic}(s)) + 1.5 \cdot \text{SurvivingMutants}(s)
$$

$$
\text{ChurnWeight}(f) = 1.0 + \ln(1 + \text{Commits}_{90d}(f)) + 0.75 \cdot \mathbb{I}(\text{InCurrentDiff}(f))
$$

$$
\text{SymbolRisk}(s) = \text{GapFactor}(s) \times \log_2(1 + \text{CyclomaticComplexity}(s)) \times \text{ChurnWeight}(f) \times \text{VisibilityWeight}(s)
$$

where $\text{VisibilityWeight}(s) = 1.25$ for exported/public/endpoint symbols and $1.0$ for internal/private helpers, and file-level risk rolls up as:

$$
\text{FileRisk}(f) = \max_{s \in f} \text{SymbolRisk}(s) + 0.25 \sum_{s \neq s_{\max}} \text{SymbolRisk}(s)
$$

This guarantees untouched legacy blind spots ($\text{Commits}_{90d} = 0 \implies \text{ChurnWeight} = 1.0$) remain visible, prevents giant files from quadratically dwarfing cohesive modules, and pushes high-complexity, frequently modified business logic to the top of the review queue.

### 5.2 Deterministic Advisory Rules (V1 Core)

By combining the coverage map with the AST, the tool automatically generates concrete, non-AI recommendations:

* **Untested Error & Guard Paths:** Flag `catch` blocks, `throw` statements, rejected promise handlers, and guard clauses (`if (!x) return ...`) with zero hits.
* **Partial Branch Splits:** Highlight exact conditions (ternary operators, `&&`/`||`, `switch` cases, pattern matching in C#) where only the happy path was executed.
* **Public Entry-Point Gaps:** Flag exported Node/TS functions, Express/Fastify handlers, or .NET Controller/Minimal API endpoints that have no test coverage or no mapped test file.
* **Uncovered Diff Lines:** Filter down to lines modified in the current Git branch or uncommitted working tree so reviews stay surgical before a PR.

### 5.3 On-Demand Assertion Audit (V2 Extension)

* **Single-File Mutation Check:** A button in the inspector triggers StrykerJS or Stryker.NET scoped strictly to the currently viewed file. Surviving mutants (e.g., flipping `age >= 18` to `age > 18` without failing any test) appear directly as high-confidence advisories pointing to missing boundary assertions.
* **Scoped AI Test Advisor (Optional):** Rather than scanning an entire repository, send a tight context payload—just the target function, its uncovered branch metadata (or surviving mutants), and 1–2 existing test cases from the mapped test file—to generate matching Vitest/Jest or xUnit/NUnit test case outlines or a ready-to-paste prompt for a coding agent.

---

## 6. GUI Layout & Review Workflow

The interface is organized into three focused views so it feels like a fast engineering workbench rather than a heavy BI dashboard:

1. **Workspace Bar (Top / Sidebar):**
   * Folder picker / recent projects list supporting polyglot monorepos (e.g., a `.NET` API alongside a `TypeScript` frontend in one repo).
   * Quick mode toggles: **All Files** vs. **Git Diff Only**; **Ingest Existing Report** vs. **Run Coverage Now**.
2. **Priority Queue (Main Triage View):**
   * Compact summary strip (Branch Coverage %, High-Risk Uncovered Symbols, Untested Error Paths).
   * Sortable table of files/methods ordered by **Risk Score**, showing: Ecosystem badge, Complexity, Branch Coverage %, Git Churn, and Top Advisory tag.
3. **Split Code & Advisory Inspector (Detail View):**
   * **Left Pane (Source Viewer):** Syntax-highlighted code with gutter markers for covered lines, uncovered lines, partial branches (showing *which* side of the condition missed), and surviving mutants.
   * **Right Pane (Advisory Panel):** Grouped checklist of actionable gaps for that file (e.g., *"Line 64: `catch (DbUpdateException)` never executed — add a failing repository mock test"*), a link to the corresponding test file, and actions to **Export Review Checklist (Markdown)** or **Copy Targeted Agent Prompt**.

---

## 7. Phased Build Plan & Verifiable Goals

### Phase 1 — Ingestion & Unified Viewer

* **Scope:** Parse one Node/TS LCOV/Istanbul report and one .NET Cobertura report into the normalized JSON schema and render the file list + line/branch code viewer.
* **Verification:** Loading a real TS repo and a real .NET repo displays identical coverage percentages and exact uncovered line/branch counts as `vitest`/`c8` and `coverlet`.

### Phase 2 — AST + Deterministic Advisories

* **Scope:** Add TypeScript Compiler API and Roslyn symbol/branch extraction, Git diff filtering, and Risk Score ranking.
* **Verification:** On a seeded test repo with intentional blind spots (untested `catch`, partial ternary, uncovered public method), the tool flags 100% of seeded gaps in the top 5 risk items while ignoring excluded generated/migration files.

### Phase 3 — Interactive Execution & Deep Audits

* **Scope:** Add one-click test execution, single-file StrykerJS/Stryker.NET mutation runs, and optional Markdown/prompt export for fixing gaps.
* **Verification:** Running a single-file mutation audit surfaces a seeded off-by-one boundary bug (`>=` vs `>`) that passed 100% line coverage.

---

## 8. Architectural Decisions & Security Guardrails (Finalized)

* \[x\] **Delivery Model — Local CLI + Browser Web Workbench (Transport-Decoupled):** Build V1–V2 as a local CLI daemon (`ata [repo-path]`) serving a React + Vite web UI on `127.0.0.1`. This inherits the developer's active shell environment (`nvm`/`fnm`, `pnpm`, `dotnet`, Docker), enables headless CI/agent execution (`ata scan --format json|markdown`) from the same core engine, and avoids macOS/Windows code-signing and sidecar bundling friction. All UI-to-server calls pass through a `TransportClient` interface so an optional Tauri v2 desktop wrapper can be added later without UI or core changes.
* \[x\] **Primary Workflow — Report Ingestion & Diff Triage First:** Phases 1–2 focus on instant ingestion of existing coverage reports (with path rebasing and stale-report warnings) and Git diff triage; Phase 3 adds interactive test execution and single-file Stryker mutation runs.
* \[x\] **AI Integration — Deterministic Core + Agent Prompt Exporter:** V1/V2 rely 100% on fast, offline deterministic AST + coverage heuristics, paired with one-click **Export Review Checklist (Markdown)** and **Copy Targeted Agent Prompt** actions rather than requiring LLM API keys.
* \[x\] **Localhost Execution Security:** Bind the local API server strictly to `127.0.0.1`, enforce `Host`/`Origin` header checks plus a per-session CSRF token, and invoke child runners via parameterized `spawn(..., { shell: false })` with cancellation and timeout controls.