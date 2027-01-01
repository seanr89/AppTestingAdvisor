# `@ata/cli`

Local CLI launcher (`ata`) and headless CI scanner (`ata scan`) for **TestBrief**.

## Commands

```bash
# Launch the local browser workbench (serves built @ata/ui + 127.0.0.1 API)
node packages/cli/dist/cli.js [repo-path] [--port 4173] [--report <path>...] [--no-open]

# Headless scan (no HTTP server)
node packages/cli/dist/cli.js scan [repo-path] [--diff] [--base <ref>] [--report <path>...] --format json|markdown [--fail-on-high-risk]
```

## Notes

* Relative `--report` paths resolve relative to `[repo-path]` (or pass an absolute path).
* `--fail-on-high-risk` exits with code `1` when high/critical advisories or high-risk symbols are present.
* Browser opening uses `spawn(..., { shell: false })` (`open` / `xdg-open` / `rundll32`).

For the full CLI flag reference, CI examples, `Makefile` targets, and troubleshooting, see [`docs/cli.md`](../../docs/cli.md).
