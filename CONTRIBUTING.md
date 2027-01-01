# Contributing to TestBrief

Thank you for contributing to **TestBrief**! This guide covers local setup, verification gates, key architectural invariants, adding new ecosystem adapters, and the pull request workflow.

For AI coding-agent conventions and a concise operational map, see [`AGENTS.md`](./AGENTS.md).

## Prerequisites

* **Node.js:** `24+`
* **pnpm:** `9+`
* **.NET SDK:** `9.0` or `10.0` (required to build `tools/dotnet-ast-analyzer` and run .NET AST tests)

## Local Setup & Development

```bash
make install   # pnpm install + dotnet restore
make build     # Build Roslyn analyzer, TS packages, and Vite UI dist
```

Without `make`:

```bash
pnpm install --frozen-lockfile
dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo
pnpm build
```

To develop the backend and frontend together with hot module replacement (HMR):

```bash
make dev REPO=fixtures/polyglot-sample
```

This starts the HTTP/SSE backend on `http://127.0.0.1:4173` and the Vite UI dev server on `http://127.0.0.1:5173`.

> **HMR proxy note:** Vite proxies `/api` to `http://127.0.0.1:4173`. If you override `PORT`, keep the default `4173` during HMR development or update `packages/ui/vite.config.ts`.

See [`docs/cli.md`](./docs/cli.md) for all `Makefile` targets, variables, and CLI options.

## Verification Gates

Run `make check` before opening a pull request:

```bash
make check
```

Or run the equivalent individual commands:

```bash
dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
```

> **Note:** Build `tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj` before running `pnpm test` on a fresh checkout so the real Roslyn bridge and E2E tests can invoke `DotNetAstAnalyzer.dll`.

## Key Architectural & Security Invariants

Keep these constraints intact in every change (full list in [`AGENTS.md`](./AGENTS.md)):

1. **Keep `@ata/ui` transport-decoupled.** All UI API/SSE calls go through `TransportClient` (`packages/ui/src/transport/http-client.ts`). Do not add raw `fetch()` calls inside `packages/ui/src/components/`.
2. **Keep `@ata/core` adapter-free.** `@ata/core` imports only `@ata/shared`—never adapter packages (`@ata/adapter-node-ts`, `@ata/adapter-dotnet`, `@ata/adapter-dart`).
3. **Preserve localhost security.** `@ata/server` binds strictly to `127.0.0.1`, validates `Host`/`Origin` headers, enforces constant-time `X-ATA-Token` / `ata_token` authentication on mutating endpoints, and guards file reads against path traversal and symlink escapes.
4. **No shell interpolation.** Invoke external tools (`git`, `dotnet`, `npx`, test runners, Stryker, `flutter`/`dart`, browser openers) exclusively via `spawn` / `execFile` with `{ shell: false }`.
5. **Risk Score invariants (`packages/shared/src/risk.ts`).** Symbols with `0` uncovered lines, `0` uncovered branches, and `0` surviving mutants must score strictly `0`. Untouched legacy code (`commits90d === 0`) keeps `churnWeight = 1.0`.
6. **Protect golden fixtures.** Do not mutate `fixtures/polyglot-sample/golden-reports/` unless intentionally changing seeded fixture code and regenerating via `./fixtures/polyglot-sample/regenerate-reports.sh` (plus updating `EXPECTED_GAPS.json`).

## Adding a New Ecosystem Adapter (e.g., Python or Go)

1. **Create a workspace package** under `packages/adapter-<lang>` (following `packages/adapter-node-ts`, `packages/adapter-dotnet`, or `packages/adapter-dart`) referencing `@ata/shared` and `@ata/core`. Add `{ "path": "./packages/adapter-<lang>" }` to root `tsconfig.json` `references` and run `pnpm install`.
2. **Implement coverage parsing** returning normalized file line/branch maps (reusing `PathRebaser` from `@ata/core` for CI/Docker prefix normalization).
3. **Implement AST extraction & reconciliation** to emit symbols, cyclomatic complexity, error paths (`try/except`, `if err != nil`), and branch spans aligned to the normalized contract in `@ata/shared` (`AdvisoryEngineInput`-compatible).
4. **Register detection, exclusions & runner commands** in `packages/core/src/detector.ts`, `packages/core/src/exclusions.ts`, and `packages/core/src/runner.ts`, and wire the adapter into `packages/server/src/analyzer.ts`.
5. **Add fixture tests & verify** coverage parity, AST extraction, and Risk Score ranking alongside existing unit and E2E suites, then run `make check`.

## Pull Request Workflow

* Do not push directly to `main`; open a feature branch for your changes.
* Keep changes focused and add/update tests alongside code changes (use `os.tmpdir()` cleaned up in `afterEach` for temp Git/FS tests).
* Ensure `make check` passes cleanly before requesting review.
* Optionally self-review your branch diff with TestBrief:
  ```bash
  make -s scan REPO=. DIFF=1 BASE=main FORMAT=markdown
  ```
