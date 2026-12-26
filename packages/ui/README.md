# `@ata/ui`

Dark-mode engineering workbench UI for **AppTestingAdvisor**, built with React 19, Vite 6, Tailwind CSS v4, and TanStack Table.

## Key Design Rule

All API and SSE communication flows strictly through `@ata/shared`'s `TransportClient` interface (`src/transport/http-client.ts`). Components must never call `fetch()` directly, keeping the UI portable to alternative desktop shells (e.g., Tauri v2).

## Development

```bash
# Run backend (127.0.0.1:4173) + Vite HMR frontend (127.0.0.1:5173) together
make dev REPO=fixtures/polyglot-sample

# Standalone Vite build & tests
pnpm --filter @ata/ui build
pnpm --filter @ata/ui test
```

## Highlights

* `WorkspaceBar` + server-backed `WorkspacePickerModal` (recent projects & directory browser)
* `KpiStrip` & `PriorityQueue` (default `riskScore` desc, `Top Advisory`, `Max CC`, `Churn (90d)`, `Stale`, `RiskBreakdownPopover`)
* **All Files vs. Git Diff Only** toggle
* `SourceInspector` (offline TS/JS/C#/JSON syntax highlighter, accessible line/partial-branch/surviving-mutant gutters, `j`/`k`/`Escape` gap navigation)
* Grouped `AdvisoryPanel` (click-to-line-range highlight, copyable linked test paths, **Export Checklist**, **Copy Agent Prompt**, **Run Mutation Audit**)
* Collapsible `RunnerDrawer` (live SSE stdout/stderr stream, elapsed timer, cancel button, auto-refresh on completion)
