# CLI & `Makefile` Reference

TestBrief provides two CLI entry points via `@ata/cli` (`ata` binary / `node packages/cli/dist/cli.js`):

1. **GUI Launcher** — Starts the local `127.0.0.1` HTTP/SSE server and serves the built React workbench.
2. **Headless Scan (`ata scan`)** — Runs workspace analysis directly with zero HTTP server startup for CI pipelines and automated agent workflows.

For quick package-level notes, see [`packages/cli/README.md`](../packages/cli/README.md). For coverage report formats and discovery rules, see [`docs/supported-coverage.md`](./supported-coverage.md).

## Prerequisites

Build the Roslyn C# AST analyzer, TypeScript packages, and Vite UI bundle before invoking `node packages/cli/dist/cli.js`:

```bash
make install   # pnpm install + dotnet restore
make build     # Build Roslyn analyzer, TS packages, and Vite UI dist
```

## GUI Launcher (`ata`)

Launch the local browser workbench against any repository:

```bash
node packages/cli/dist/cli.js [repo-path] [options]
```

When linked or installed globally, invoke `ata [repo-path] [options]` directly.

### GUI Launcher Options

| Option | Short | Default | Description |
| :--- | :--- | :--- | :--- |
| `[repo-path]` | — | — | Optional repository path to analyze on startup (resolved to an absolute path). |
| `--port <number>` | `-p` | `4173` | Port to bind strictly on `127.0.0.1` (`0`–`65535`; use `0` for an ephemeral port). |
| `--report <path>` | `-r` | Auto-discover | Coverage report file, directory, or trailing `dir/*` glob. Repeatable. Relative paths resolve against `[repo-path]`. |
| `--no-open` | — | `false` | Do not automatically open the default browser with the bootstrap URL. |
| `--help` | `-h` | `false` | Show CLI help text and exit. |

Browser launching uses parameterized `spawn(..., { shell: false })` (`open` on macOS, `xdg-open` on Linux, `rundll32` on Windows).

### Example

```bash
node packages/cli/dist/cli.js /path/to/ts-repo --report /path/to/ts-repo/coverage --port 4173
```

## Headless Scan Mode (`ata scan`)

Run analysis with zero HTTP server startup and write structured output directly to `stdout`:

```bash
node packages/cli/dist/cli.js scan [repo-path] [options]
```

When linked or installed globally, invoke `ata scan [repo-path] [options]`.

### `ata scan` Options

| Option | Short | Default | Description |
| :--- | :--- | :--- | :--- |
| `[repo-path]` | — | Current working directory | Repository path to analyze. |
| `--diff` | — | `false` | Analyze only files changed in the current Git diff. |
| `--base <ref>` | — | — | Git base ref for diff detection (e.g., `main`, `origin/main`). |
| `--report <path>` | `-r` | Auto-discover | Coverage report file, directory, or trailing `dir/*` glob. Repeatable. Relative paths resolve against `[repo-path]`. |
| `--format <format>` | `-f` | `json` | Output format: `json` or `markdown`. |
| `--fail-on-high-risk` | — | `false` | Exit with code `1` when high/critical advisories or symbols with `riskScore >= 10` are detected. |
| `--help` | `-h` | `false` | Show `ata scan` help text and exit. |

### CI & Pipeline Examples

```bash
# JSON output (full WorkspaceAnalysis schema)
node packages/cli/dist/cli.js scan [repo-path] --format json

# Markdown review checklist filtered to the current Git diff
node packages/cli/dist/cli.js scan [repo-path] --diff --base main --format markdown

# Fail CI (exit code 1) if high/critical advisories or high-risk symbols are detected
node packages/cli/dist/cli.js scan [repo-path] --report "golden-reports/*" --format json --fail-on-high-risk
```

## `Makefile` Wrapper Targets

The root [`Makefile`](../Makefile) wraps full-stack builds, local serving, headless scans, and verification gates:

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

### All Targets

| Target | Purpose |
| :--- | :--- |
| `help` | Show available targets and configurable variables. |
| `check-tools` | Verify `node` (`>=24`), `pnpm` (`>=9`), and `dotnet` (`9.0`/`10.0` SDK) are on `PATH`. |
| `install` | Install Node workspace dependencies (`pnpm install`) and restore the .NET analyzer (`dotnet restore`). |
| `build-analyzer` | Build `tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj`. |
| `build` | Build the Roslyn analyzer, TypeScript packages, and Vite UI bundle. |
| `run` | Build and launch the combined local workbench (`REPO`, `REPORT`, `PORT`, `NO_OPEN`). |
| `demo` | Build and launch the workbench against `fixtures/polyglot-sample` using `golden-reports`. |
| `dev` | Start backend (`127.0.0.1:PORT`) and Vite HMR UI (`127.0.0.1:UI_PORT`) together with `ATA_SESSION_TOKEN` and `ATA_ALLOWED_ORIGINS`. |
| `scan` | Build (logging to `stderr` so `stdout` stays pipeable) and run `ata scan`. |
| `lint` | Run Biome lint/format checks (`pnpm lint`). |
| `typecheck` | Run TypeScript typechecking across all packages (`pnpm typecheck`). |
| `test` | Build the Roslyn analyzer and run the Vitest suite (`pnpm test`). |
| `check` | Run full verification suite (`build-analyzer`, `lint`, `typecheck`, `test`). |
| `clean` | Remove `dist/`, `*.tsbuildinfo`, and .NET `bin/` / `obj/` outputs. |

### `Makefile` Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `REPO` | `<none>` | Path to repository to analyze. |
| `REPORT` | `<none>` | Coverage report file, directory, or glob. |
| `PORT` | `4173` | Backend HTTP/SSE port on `127.0.0.1`. |
| `UI_PORT` | `5173` | Vite HMR port for `make dev`. |
| `FORMAT` | `markdown` | Output format for `make scan` (`json` \| `markdown`). |
| `DIFF` | `0` | Set to `1` to filter `make scan` to the current Git diff. |
| `BASE` | `<none>` | Optional base Git ref for `make scan DIFF=1`. |
| `FAIL_ON_HIGH_RISK` | `0` | Set to `1` to exit non-zero on high-risk gaps. |
| `NO_OPEN` | `0` | Set to `1` to skip auto-opening the browser. |

> **Pipeable output:** `make scan` redirects `make build` output to `stderr`, so `make -s scan REPO=. FORMAT=json | jq .` receives clean JSON on `stdout`.

## CLI & Local Dev Troubleshooting

* **`0 files` returned with `--report`** — Relative `--report` paths resolve relative to `[repo-path]`; pass either a repo-relative path (e.g., `golden-reports`) or an absolute path.
* **`make dev` proxy port** — Vite proxies `/api` to `http://127.0.0.1:4173`. If you override `PORT`, keep the default `4173` during HMR development or update `packages/ui/vite.config.ts`.
* **`403 Forbidden` on API mutations** — Mutating endpoints require the per-session `X-ATA-Token` header (or `ata_token` cookie set by opening the printed bootstrap URL) and a matching `127.0.0.1` / `localhost` `Host` & `Origin`.

## Related Docs

* [Back to TestBrief README](../README.md)
* [Supported Coverage & Normalization](./supported-coverage.md)
* [`@ata/cli` Package Notes](../packages/cli/README.md)
* [Export & Agent Prompts Guide](./guides/export-and-agent-prompts.md)
