# AGENTS.md — Repository Guide for Coding Agents

Concise operational context, architectural invariants, commands, and workflows for AI coding agents working in **AppTestingAdvisor**.

## Project Overview

AppTestingAdvisor is a local-first engineering workbench (CLI + Browser Web GUI) that reviews **Node.js / TypeScript** and **.NET (C#)** repositories, identifies high-risk testing blind spots (untested error paths, partial branches, zero-coverage exports, uncovered diff lines, and surviving boundary mutants), and exports Markdown checklists or compact coding-agent prompts.

* **Stack:** `pnpm` 9+ monorepo, Node.js 24+, TypeScript 5.9 (`NodeNext` ESM, strict), Zod 3, Vitest 3, Biome 2.6, React 19 + Vite 6 + Tailwind CSS v4 + TanStack Table, .NET 9/10 SDK (`Microsoft.CodeAnalysis.CSharp` 5.0).
* **Zero cloud runtime:** Everything executes locally on `127.0.0.1` against repositories on disk.

## Repository Map

| Path | Package / Role | Key Responsibilities |
| :--- | :--- | :--- |
| `packages/shared` | `@ata/shared` | Zod Normalized Analysis Model schemas (`schema.ts`), `TransportClient` contract (`transport.ts`), symbol-first log-damped Risk Score math (`risk.ts`). |
| `packages/core` | `@ata/core` | Workspace detector (`detector.ts`), noise exclusions (`exclusions.ts`), Docker/CI/Windows path rebaser (`path-rebaser.ts`), stale-report check (`staleness.ts`), Git 90d churn & `-U0` diff mapper (`git-service.ts`), test-to-source linker (`test-linker.ts`), V1 deterministic advisory engine (`advisory-engine.ts`), Markdown/prompt exporters (`exporters.ts`), safe runner orchestrator (`runner.ts`). |
| `packages/adapter-node-ts` | `@ata/adapter-node-ts` | Istanbul JSON, LCOV, and Cobertura XML parsers; report priority resolver (`istanbul-json > lcov > cobertura-xml`); single-pass `ts.createSourceFile` AST extractor & coverage reconciler; StrykerJS adapter. |
| `packages/adapter-dotnet` | `@ata/adapter-dotnet` | Cobertura XML & Coverlet JSON parsers; C# compiler state-machine demangler (`<MethodAsync>d__N`, `<>c__DisplayClass*`); multi-project aggregator; batch Roslyn stdin/stdout bridge (`roslyn-bridge.ts`) & reconciler; Stryker.NET adapter. |
| `packages/server` | `@ata/server` | Zero-dep `node:http` API bound strictly to `127.0.0.1`: M2 analyzer pipeline (`analyzer.ts`), `Host`/`Origin`/CSRF token & path-traversal security (`security.ts`), recent workspaces store (`workspace-store.ts`), `/api/export`, `/api/runs*` SSE streaming, `/api/mutation-audit`, static SPA serving with `<meta name="ata-token">` injection. |
| `packages/cli` | `@ata/cli` (`ata`) | GUI launcher (`ata [repo-path]`) and headless CI scanner (`ata scan`). |
| `packages/ui` | `@ata/ui` | Dark-mode React + Vite workbench: `HttpTransportClient`, Workspace Picker modal, Priority Queue, Risk Breakdown popover, **All Files vs. Git Diff Only** toggle, Split Source Inspector (offline TS/JS/C#/JSON syntax highlighter, accessible gutters, partial-branch & surviving-mutant callouts, `j`/`k` gap nav), grouped `AdvisoryPanel`, `ExportPreviewModal`, and SSE `RunnerDrawer`. |
| `tools/dotnet-ast-analyzer` | `DotNetAstAnalyzer` | Batch C# console app using pure `CSharpSyntaxTree.ParseText` (`RollForward=Major`, zero MSBuild restore of target repos). Reads `{ "files": [...] }` JSON on stdin, emits symbols/routes/complexity/errorPaths/branches JSON on stdout. |
| `fixtures/polyglot-sample` | Fixture workspace | Seeded `ts-app` (Vitest + Istanbul) and `dotnet-api` (`net9.0` + xUnit + Coverlet), golden reports under `golden-reports/`, `EXPECTED_GAPS.json`, and `regenerate-reports.sh`. |

## Architectural & Security Invariants

Do **not** break these constraints when modifying the codebase:

1. **Keep `@ata/ui` transport-decoupled.** All UI API/SSE calls must go through `TransportClient` (`packages/ui/src/transport/http-client.ts`). Never add raw `fetch()` calls inside `packages/ui/src/components/`.
2. **Keep `@ata/core` adapter-free.** `@ata/core` imports only `@ata/shared` (never `@ata/adapter-node-ts` or `@ata/adapter-dotnet`). Use structural input types like `AdvisoryEngineInput` to prevent circular dependencies.
3. **Preserve localhost security.**
   * `@ata/server` must bind strictly to `127.0.0.1` (refuse non-loopback hosts).
   * Validate `Host` and `Origin` headers; require constant-time `X-ATA-Token` / `ata_token` authentication on all mutating endpoints (`POST /api/workspace/select`, `POST /api/export`, `POST /api/runs`, `POST /api/runs/:id/cancel`, `POST /api/mutation-audit`).
   * Guard every workspace and static file read with `resolveSafeWorkspaceFilePath` / `resolveSafeStaticFilePath` (no `..`, null bytes, or symlink escapes).
4. **No shell interpolation.** Invoke `git`, `dotnet`, `npx`, test runners, Stryker, and browser openers exclusively via `spawn`/`execFile` with `{ shell: false }`. Validate user-supplied command overrides and refs against injection.
5. **Risk Score invariants (`packages/shared/src/risk.ts`).**
   * A symbol with `0` uncovered lines, `0` uncovered branches, and `0` surviving mutants **must** score strictly `0`.
   * Untouched legacy blind spots (`commits90d === 0`) keep `churnWeight = 1.0` (never multiplied to `0`).
   * Excluded noise files (`*.d.ts`, barrel `index.ts`, `Migrations/`, `*.Designer.cs`, auto-property DTO records) must never leak into ranked results.
6. **TypeScript Compiler API version.** Keep `typescript` pinned to `^5.9.3` so `ts.createSourceFile` stays on the stable JS Compiler API.
7. **Graceful degradation.** Missing `dotnet`/Roslyn DLL or missing StrykerJS/Stryker.NET must degrade gracefully with structured warnings/setup hints rather than crashing the server.
8. **Do not mutate `fixtures/polyglot-sample/golden-reports/`** unless intentionally changing seeded fixture code and regenerating via `./fixtures/polyglot-sample/regenerate-reports.sh` + updating `EXPECTED_GAPS.json`.

## Essential Commands

```bash
# Prerequisites: Node >=24, pnpm >=9, .NET SDK 9.0 or 10.0

make check                  # Build Roslyn analyzer + lint + typecheck + full Vitest suite
make build                  # Build Roslyn analyzer + all TS packages + Vite UI dist
make demo                   # Build & launch workbench on fixtures/polyglot-sample
make dev REPO=fixtures/polyglot-sample  # Backend (127.0.0.1:4173) + Vite HMR (127.0.0.1:5173)
make scan REPO=fixtures/polyglot-sample FORMAT=json

# Equivalent direct commands
dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo
pnpm install --frozen-lockfile
pnpm lint                   # biome check .
pnpm lint:fix               # biome check --write .
pnpm typecheck              # tsc -p tsconfig.json --noEmit && pnpm -r --if-present typecheck
pnpm build                  # pnpm -r --if-present build
pnpm test                   # vitest run (root discovers packages/*/{src,test,tests}/**/*.test.{ts,tsx})
pnpm --filter @ata/core test
```

> **Note:** Build `tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj` before running `pnpm test` on a fresh checkout so the real Roslyn bridge and E2E tests can invoke `DotNetAstAnalyzer.dll`.

## Common Agent Workflows

### Adding a New Ecosystem Adapter (e.g., Python or Go)
1. Create `packages/adapter-<lang>` following `packages/adapter-node-ts` (`composite: true`, `tsconfig.test.json`, `typecheck` building `../shared ../core` before `tsc -p tsconfig.test.json --noEmit`, `test` running `vitest run --root ../.. packages/adapter-<lang>/src`).
2. Add `{ "path": "./packages/adapter-<lang>" }` to root `tsconfig.json` `references` and run `pnpm install`.
3. Reuse `PathRebaser` from `@ata/core` for container/CI prefix rebasing.
4. Emit `AdvisoryEngineInput`-compatible reconciled symbols, error paths, and `BranchSpan[]`.
5. Register detection, noise exclusions, and runner commands in `packages/core/src/{detector,exclusions,runner}.ts` and wire into `packages/server/src/analyzer.ts`.
6. Update `EXPECTED_GAPS.json` / tests and verify `make check`.

### Updating the Normalized Schema
1. Edit `packages/shared/src/schema.ts` (and `transport.ts` if API payloads change) keeping Zod v3/v4 compatibility (two-arg `z.record(z.string(), ...)`).
2. Rebuild `@ata/shared`, update downstream producers/consumers, and run `make check`.

### Self-Reviewing Changes with AppTestingAdvisor
```bash
make -s scan REPO=. DIFF=1 BASE=main FORMAT=markdown
```

## Coding & Verification Conventions

* **Modules & TS:** ESM (`"type": "module"`, `.js` extensions on relative imports), `strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`.
* **Formatting / Linting:** Biome 2.6 (`biome.json`, 2-space indent, `preset: "recommended"`).
* **C#:** `<TargetFramework>net9.0</TargetFramework>`, `<RollForward>Major</RollForward>`, `<Nullable>enable</Nullable>`, `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`.
* **Tests:** Use `os.tmpdir()` cleaned up in `afterEach` for temp Git/FS tests. Give multi-subprocess E2E tests explicit Vitest timeouts (e.g., `30_000`) to avoid CI flakes on `ubuntu-latest`.
* **Git / PRs:** Do not push directly to `main` unless asked; open feature branches and ensure `make check` passes cleanly.
