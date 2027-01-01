# Live Coverage Runner (SSE)

When coverage reports are missing or flagged as **Stale**, you can regenerate them directly from the workbench using **Run Coverage Now**—no context switch back to a terminal required.

![Live Runner drawer displaying completed dotnet test coverage output streamed over SSE with exit status 0](../images/runner-drawer.png)

## How It Works

1. Click **Run Coverage Now** in the workbench to start the detected test command for the active workspace (`POST /api/runs`).
2. TestBrief spawns the child process locally using parameterized `spawn(..., { shell: false })` with command validation—no shell interpolation is performed.
3. The collapsible **Live Runner** drawer opens and streams live `stdout`/`stderr` output over **Server-Sent Events (SSE)** (`GET /api/runs/:id/stream`), with history replay and heartbeats.
4. Track progress with the elapsed timer and final exit status badge.
5. Click **Cancel** at any time to terminate the active run cleanly (`POST /api/runs/:id/cancel`).
6. When the run finishes with exit status `0`, TestBrief **automatically refreshes workspace analysis** so stale badges clear and updated coverage/risk scores appear immediately.

## Security & Concurrency Notes

* All runner endpoints (`POST /api/runs`, `POST /api/runs/:id/cancel`, and `GET /api/runs/:id/stream`) are enforced by `@ata/server`'s `127.0.0.1` `Host`/`Origin` validation and per-session token (`X-ATA-Token` / `ata_token` cookie / `?token=` for SSE).
* Only one active run is permitted per workspace at a time (starting a second run returns `409 Conflict`).
* Runs are bounded by a timeout (default 10 minutes) with a graceful `SIGTERM` → `SIGKILL` shutdown window.

## Related

* **Previous:** [Targeted Coding-Agent Prompt Export](./export-and-agent-prompts.md)
* [Back to TestBrief README](../../README.md)
* [Supported Coverage & Normalization](../supported-coverage.md)
* [CLI & `Makefile` Reference](../cli.md)
