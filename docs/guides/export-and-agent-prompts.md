# Targeted Coding-Agent Prompt Export

Once you have triaged a blind spot in the **Source Inspector** or **Advisory Panel**, TestBrief generates concise, scoped Markdown exports ready to share in a PR review or paste directly into a coding agent.

![Targeted Coding Agent Prompt preview modal showing generated Markdown instructions and C# source excerpt](../images/export-prompt-modal.png)

## Export Options

* **Copy Agent Prompt** — Generates a compact, targeted Markdown prompt containing:
  * Exact symbol signature and file path
  * Relevant source excerpt
  * Uncovered lines, partial branches, or surviving boundary mutants
  * Detected test framework and linked test file context
* **Export Checklist** — Generates a structured Markdown checklist summarizing prioritized testing blind spots for manual review or issue tracking.

## Export Preview Modal

When you click **Copy Agent Prompt** or **Export Checklist**—or when browser clipboard access is unavailable—the **Export Preview** modal opens so you can:

1. Review the exact generated Markdown before pasting or sharing.
2. Copy the content directly to the clipboard.
3. Download the export as a local file.

## Headless Equivalent (`ata scan`)

To generate exports in CI pipelines or automated agent workflows without starting the browser workbench, use `ata scan`:

```bash
# Markdown checklist for the current Git diff
node packages/cli/dist/cli.js scan [repo-path] --diff --base main --format markdown

# Full structured JSON (WorkspaceAnalysis schema)
node packages/cli/dist/cli.js scan [repo-path] --format json
```

See the [CLI & `Makefile` Reference](../cli.md) for all flags, exit codes, and `make scan` examples.

## Next & Related

* **Previous:** [Split Source Inspector & Grouped Advisory Panel](./source-inspector-and-advisories.md)
* **Next:** [Live Coverage Runner (SSE)](./live-coverage-runner.md)
* [Back to TestBrief README](../../README.md)
