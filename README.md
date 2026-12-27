# TestBrief

A local-first engineering workbench (CLI + Browser Web GUI) that reviews **Node.js / TypeScript** and **.NET (C#)** applications, identifies high-risk testing blind spots (untested error paths, partial branches, zero-coverage entry points, and surviving boundary mutants), and generates actionable test advisories and targeted coding-agent prompts.

![TestBrief Priority Queue workbench displaying polyglot Node.js/TypeScript and .NET coverage KPIs, stale-report badges, and risk-ranked files](./docs/images/workbench-overview.png)

## Architecture Overview

TestBrief runs entirely on your machine with zero cloud dependencies:

* **Local CLI (`@ata/cli`) & HTTP/SSE Server (`@ata/server`)** — Binds strictly to `127.0.0.1` with `Host`/`Origin` verification, per-session CSRF token guards (`X-ATA-Token` / `<meta name="ata-token">`), and safe workspace-bound file reads. Exposes REST APIs, Server-Sent Events (SSE) for live test runner logs, and serves the built React workbench.
* **Browser Web Workbench (`@ata/ui`)** — React + Vite single-page workbench providing a Priority Queue, **All Files vs. Git Diff Only** filtering, transparent Risk Score breakdown popovers, syntax-highlighted split Source Inspector with partial-branch & surviving-mutant gutters, grouped Advisory Panel, Markdown checklist export, **Copy Agent Prompt**, live **Run Coverage Now** drawer, and on-demand **Run Mutation Audit**.
* **`TransportClient` Boundary (`@ata/shared`)** — All UI components communicate strictly through the `TransportClient` interface (implemented today over localhost HTTP/SSE in `HttpTransportClient`, keeping the UI decoupled for alternative hosts such as Tauri).
* **Analysis Core (`@ata/core`)** — Workspace detection, ecosystem noise exclusions, coverage path rebasing, stale-report detection, 90-day Git churn & diff mapping, test-to-source file linking, symbol-first log-damped Risk Score ranking, V1 deterministic advisory rules, Markdown/prompt exporters, and safe child-process runner orchestration.
* **Polyglot Ecosystem Adapters**
  * **Node.js / TypeScript (`@ata/adapter-node-ts`)** — Istanbul JSON, LCOV, and Cobertura XML parsers + TypeScript Compiler API (`ts.createSourceFile`) AST extractor + StrykerJS mutation adapter.
  * **.NET / C# (`@ata/adapter-dotnet` + `tools/dotnet-ast-analyzer`)** — Cobertura XML & Coverlet JSON parsers with C# async/lambda state-machine demangling + batch Roslyn `CSharpSyntaxTree` CLI helper + Stryker.NET mutation adapter.

### Package Map

| Package / Directory | Purpose |
| :--- | :--- |
| `packages/shared` | Zod Normalized Analysis Model schema, `TransportClient` types, Risk Score math |
| `packages/core` | Detector, exclusions, path rebaser, staleness, Git churn/diff, test linker, advisory rules, exporters, runner |
| [`packages/adapter-node-ts`](./packages/adapter-node-ts/README.md) | Node/TS coverage parsers, TS AST extractor & reconciler, StrykerJS adapter |
| [`packages/adapter-dotnet`](./packages/adapter-dotnet/README.md) | .NET coverage parsers, C# state-machine demangler, Roslyn bridge & reconciler, Stryker.NET adapter |
| [`packages/server`](./packages/server/README.md) | Localhost `127.0.0.1` HTTP/SSE API server & security middleware |
| [`packages/cli`](./packages/cli/README.md) | `ata` workbench launcher & headless `ata scan` CLI |
| [`packages/ui`](./packages/ui/README.md) | React 19 + Vite + Tailwind v4 browser workbench UI |
| [`tools/dotnet-ast-analyzer`](./tools/dotnet-ast-analyzer/README.md) | Batch Roslyn `CSharpSyntaxTree` CLI helper (`net9.0`, `RollForward=Major`) |
| `fixtures/polyglot-sample` | Seeded `ts-app` + `dotnet-api` fixture workspace with golden reports & `EXPECTED_GAPS.json` |

## Prerequisites & Local Build

* **Node.js:** `24+`
* **pnpm:** `9+`
* **.NET SDK:** `9.0` or `10.0` (required to compile `tools/dotnet-ast-analyzer` and run .NET AST analysis)

```bash
make install   # pnpm install + dotnet restore
make build     # Build Roslyn analyzer, TS packages, and Vite UI dist
```

Or without `make`:

```bash
pnpm install --frozen-lockfile
pnpm build
dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo
```

## Quickstart with `make`

The root [Makefile](./Makefile) wraps full-stack builds, local serving, headless scans, and verification:

```bash
make help                                              # List all targets & variables
make demo                                              # Build & launch workbench on fixtures/polyglot-sample
make run REPO=/path/to/repo REPORT=/abs/path/coverage  # Build & launch against any local repository
make dev REPO=fixtures/polyglot-sample                 # Backend (127.0.0.1:4173) + Vite HMR UI (127.0.0.1:5173)
make scan REPO=fixtures/polyglot-sample FORMAT=markdown
make scan REPO=. DIFF=1 BASE=main FORMAT=json          # Pipeable clean JSON on stdout (build logs go to stderr)
make check                                             # Build analyzer + lint + typecheck + test
make clean                                             # Remove dist, tsbuildinfo, and .NET bin/obj outputs
```

Key `Makefile` variables: `REPO`, `REPORT`, `PORT` (`4173`), `UI_PORT` (`5173`), `FORMAT` (`markdown`|`json`), `DIFF` (`0`|`1`), `BASE`, `FAIL_ON_HIGH_RISK` (`0`|`1`), and `NO_OPEN` (`0`|`1`).

## Workbench Walkthrough

Screenshots below are captured against the seeded [`fixtures/polyglot-sample`](./fixtures/polyglot-sample) workspace (combining Node.js/TypeScript and .NET/C# apps).

### Priority Queue & Risk Score Breakdown

Files are ranked by their highest-risk symbol using a transparent, log-damped Risk Score. Hover or focus any score badge to inspect the exact `gapFactor × complexityFactor × churnWeight × visibilityWeight` formula, or switch between **All Files** and **Git Diff Only** in the top bar.

![Priority Queue with the Risk Breakdown popover showing exact factor multipliers for a high-risk TypeScript export](./docs/images/priority-queue-risk-breakdown.png)

### Split Source Inspector & Grouped Advisory Panel

Click any row to open the syntax-highlighted Source Inspector with line/branch coverage gutters, inline partial-branch callouts, linked test files, keyboard gap navigation (`j`/`k`), and grouped advisories.

![Split Source Inspector displaying C# switch and null-coalescing partial-branch callouts alongside the grouped Advisory Panel](./docs/images/source-inspector-advisory.png)

### Targeted Coding-Agent Prompt Export

Click **Copy Agent Prompt** (or **Export Checklist**) to generate a scoped Markdown prompt containing the exact symbol signature, source excerpt, uncovered branches, and test framework context. When clipboard access is unavailable, the **Export Preview** modal lets you review, copy, or download the file directly.

![Targeted Coding Agent Prompt preview modal showing generated Markdown instructions and C# source excerpt](./docs/images/export-prompt-modal.png)

### Live Coverage Runner (SSE)

Click **Run Coverage Now** to execute the detected test command locally with live Server-Sent Events (SSE) output streamed into the collapsible **Live Runner** drawer. When the run completes, TestBrief refreshes workspace analysis automatically.

![Live Runner drawer displaying completed dotnet test coverage output streamed over SSE with exit status 0](./docs/images/runner-drawer.png)

## End-to-End Walkthroughs

### Reviewing a Node.js / TypeScript Repository

1. Generate an Istanbul JSON (preferred for exact branch column spans) or LCOV report:
   ```bash
   npx vitest run --coverage   # or jest --coverage / c8 npm test
   ```
2. Launch TestBrief (or use `make run`):
   ```bash
   node packages/cli/dist/cli.js /path/to/ts-repo --report /path/to/ts-repo/coverage
   ```
3. Triage the highest-risk symbols in the **Priority Queue**, click any finding in the **Advisory Panel** to jump to the exact lines, and click **Copy Agent Prompt** to paste a tightly scoped remediation prompt into your coding agent.

### Reviewing a .NET (C#) Repository

1. Collect Cobertura XML or Coverlet JSON coverage:
   ```bash
   dotnet test --collect:"XPlat Code Coverage"
   ```
2. Launch TestBrief:
   ```bash
   node packages/cli/dist/cli.js /path/to/dotnet-repo
   ```
   `TestResults/**/coverage.cobertura.xml` and `coverage.json` reports are auto-discovered, and compiler-generated async/lambda state machines (`<MethodAsync>d__N`, `<>c__DisplayClass*`) are demangled back into their declaring C# methods automatically.

## CLI Usage

### Launch the Browser Workbench

```bash
node packages/cli/dist/cli.js [repo-path] [options]

# Options:
#   -p, --port <number>   Port to bind on 127.0.0.1 (default: 4173; 0 for ephemeral)
#   -r, --report <path>   Coverage report file, directory, or dir/* glob (repeatable)
#       --no-open         Do not automatically open the browser
#   -h, --help            Show help
```

When linked or installed globally (`ata` binary), invoke `ata [repo-path] [options]` directly.

### Headless Scan Mode (`ata scan`)

Run analysis with zero HTTP server startup for CI pipelines or automated agent workflows:

```bash
# JSON output (full WorkspaceAnalysis schema)
node packages/cli/dist/cli.js scan [repo-path] --format json

# Markdown review checklist filtered to the current Git diff
node packages/cli/dist/cli.js scan [repo-path] --diff --base main --format markdown

# Fail CI (exit code 1) if high/critical advisories or high-risk symbols are detected
node packages/cli/dist/cli.js scan [repo-path] --report "golden-reports/*" --format json --fail-on-high-risk
```

Supported `ata scan` flags: `--diff`, `--base <ref>`, `-r, --report <path>`, `-f, --format json|markdown`, `--fail-on-high-risk`, `-h, --help`.

## Supported Coverage Formats & Normalization

| Ecosystem | Format | Typical Report File |
| :--- | :--- | :--- |
| **Node.js / TypeScript** | Istanbul JSON | `coverage-final.json` |
| **Node.js / TypeScript** | LCOV | `lcov.info` |
| **Node.js / TypeScript** | Cobertura XML | `cobertura-coverage.xml` |
| **.NET (C#)** | Cobertura XML | `coverage.cobertura.xml` |
| **.NET (C#)** | Coverlet JSON | `coverage.json` |

Key normalization features:

* **C# Async & Lambda State-Machine Demangling** — Compiler-generated classes (`<MethodAsync>d__N`, `<>c__DisplayClass*`) are folded back into their enclosing C# method line and branch spans so async `catch` blocks and lambdas attribute accurately.
* **Coverage Path Rebasing** — Maps CI/Docker container prefixes (e.g., `/workspace/...`, `C:\build\...`) back to local repository-relative POSIX paths.
* **Stale Report Detection** — Flags files whose source `mtime` exceeds their coverage report `mtime` with prominent warnings in both the Priority Queue and Source Inspector.
* **Noise Exclusions** — Excludes declaration files (`*.d.ts`), barrel re-exports (`index.ts`), database migrations (`Migrations/`), generated designer files (`*.Designer.cs`), and auto-property DTO records so rankings stay focused on real logic.

## Optional Mutation Audits (StrykerJS & Stryker.NET)

Deterministic coverage analysis cannot catch 100%-covered boundary bugs (such as `age >= 18` tested only with `age = 25`). You can run on-demand, single-file mutation audits directly from the Advisory Panel's **Run Mutation Audit** button (or via `POST /api/mutation-audit`).

Mutation tooling is **optional**. When missing, the workbench shows a non-fatal setup notice with the exact command to install it:

* **Node.js / TypeScript (StrykerJS)**

  ```bash
  pnpm add -D @stryker-mutator/core @stryker-mutator/vitest-runner
  ```

* **.NET / C# (Stryker.NET)**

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
* **Stale coverage warning banner** — Source files were modified after the coverage report timestamp. Click **Run Coverage Now** in the workbench (or re-run your test suite) to refresh.
* **`make dev` proxy port** — Vite proxies `/api` to `http://127.0.0.1:4173`; if you override `PORT`, keep the default `4173` during HMR dev or update `packages/ui/vite.config.ts`.
* **`403 Forbidden` on API mutations** — Mutating endpoints require the per-session `X-ATA-Token` header (or `ata_token` cookie set by opening the printed bootstrap URL) and a matching `127.0.0.1` / `localhost` `Host` & `Origin`.

## Contributing

### Adding a New Ecosystem Adapter (e.g., Python or Go)

1. **Create a workspace package** under `packages/adapter-<lang>` (following `packages/adapter-node-ts` or `packages/adapter-dotnet`) referencing `@ata/shared` and `@ata/core`.
2. **Implement coverage parsing** returning normalized file line/branch maps (reusing `PathRebaser` from `@ata/core` for CI/Docker prefix normalization).
3. **Implement AST extraction & reconciliation** to emit symbols, cyclomatic complexity, error paths (`try/except`, `if err != nil`), and branch spans aligned to the normalized contract in `@ata/shared`.
4. **Register detection & exclusions** in `packages/core/src/detector.ts` and `packages/core/src/exclusions.ts`, and wire the adapter into `packages/server/src/analyzer.ts` and `packages/core/src/runner.ts`.
5. **Add fixture tests** verifying coverage parity, AST extraction, and Risk Score ranking alongside existing unit and E2E benchmark suites.

### Verification Gates

Run `make check` (or the individual steps below) before opening a PR:

```bash
dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

## Documentation

* **[AGENTS.md](./AGENTS.md)** — Repository map, architectural/security invariants, commands, and workflows for AI coding agents.
* **[CHANGELOG.md](./CHANGELOG.md)** — Milestone-by-milestone history across `M0`–`M3` and DX updates.
* **[Architecture & Design Specification](./test-coverage-application-review-gui-design.md)** — Core assumptions, Web vs. Desktop shell architecture, Normalized Analysis Model, Node/TS & .NET adapters, symbol-first Risk Score math, and V1–V2 advisory rules.
* **[Implementation Order & Ticket Roadmap](./docs/IMPLEMENTATION_ORDER.md)** — Milestone gates (`M0`–`M3`), Mermaid dependency DAG, parallel execution waves, and full specifications for tickets `T1`–`T18`.
