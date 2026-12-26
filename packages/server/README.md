# `@ata/server`

Zero-dependency `node:http` API server for **AppTestingAdvisor**, bound strictly to `127.0.0.1`.

## Endpoints

| Method & Path | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | Host/Origin | Health, version, active workspace path |
| `GET /api/workspace` | Host/Origin | Full `WorkspaceAnalysis` (supports `?diffOnly=1`) |
| `POST /api/workspace/select` | Token + Host/Origin | Switch & analyze workspace, persist in recent list |
| `GET /api/workspaces/recent` | Host/Origin | Recent workspaces from `~/.app-testing-advisor/workspaces.json` |
| `GET /api/fs/directories` | Host/Origin | Safe directory browser for the UI folder picker modal |
| `GET /api/files` | Host/Origin | Filtered/sorted `FileAnalysisRecord[]` |
| `GET /api/file?path=` / `/api/files/:encodedPath` | Host/Origin | Source code + coverage/advisories (traversal-guarded) |
| `POST /api/export` | Token + Host/Origin | Generate `markdown`, `json`, or `agent-prompt` exports |
| `POST /api/runs` | Token + Host/Origin | Start coverage run (`202` / `409` if already active) |
| `GET /api/runs/:id/stream` | Token (header/cookie/`?token=`) | SSE log stream with history replay & heartbeats |
| `POST /api/runs/:id/cancel` | Token + Host/Origin | Cancel active run cleanly |
| `POST /api/mutation-audit` | Token + Host/Origin | Run scoped single-file StrykerJS / Stryker.NET audit |

## Security

* Refuses non-loopback bind hosts.
* Validates `Host` and `Origin` headers to block DNS rebinding and CSRF.
* Injects `<meta name="ata-token">` and sets `ata_token` (`HttpOnly; SameSite=Strict`) only on authenticated bootstrap URL requests.
* Enforces `resolveSafeWorkspaceFilePath` / `resolveSafeStaticFilePath` (blocks `..`, null bytes, and symlink escapes).
