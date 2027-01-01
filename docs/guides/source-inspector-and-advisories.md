# Split Source Inspector & Grouped Advisory Panel

Clicking any row in the **Priority Queue** opens the split **Source Inspector** alongside the grouped **Advisory Panel**, giving you line-level context for every testing blind spot without leaving the workbench.

![Split Source Inspector displaying C# switch and null-coalescing partial-branch callouts alongside the grouped Advisory Panel](../images/source-inspector-advisory.png)

## Source Inspector

* **Offline Syntax Highlighting** — Highlights TypeScript, JavaScript, C#, and JSON locally in the browser with no external CDN calls.
* **Accessible Coverage Gutters** — Shows line coverage, partial-branch indicators, and surviving-mutant markers directly beside each line number.
* **Inline Callouts** — Highlights partial branches (such as uncovered `??` fallbacks, ternary arms, or `switch` cases) and surviving boundary mutants inline inside the code view.
* **Stale-Report Context** — Displays stale warnings when the inspected source file has been modified more recently than the active coverage report.
* **Keyboard Gap Navigation** — Move quickly between uncovered lines, partial branches, and advisories using:
  * `j` — Jump to the next gap
  * `k` — Jump to the previous gap
  * `Escape` — Clear the active highlight / close popovers

## Grouped Advisory Panel

* **Deterministic V1 Advisories** — Groups findings by symbol/rule (e.g., untested error paths, partial branches, zero-coverage public entry points, and surviving mutants from optional Stryker runs).
* **Click-to-Line-Range Highlight** — Click any finding in the Advisory Panel to scroll the Source Inspector and highlight the exact line range.
* **Linked Test Files** — Surfaces matching test files linked to the inspected source file with copyable paths so you know where to add new cases.
* **Direct Remediation Actions** — From the panel you can:
  * Click **Export Checklist** or **Copy Agent Prompt** (see [Export & Agent Prompts](./export-and-agent-prompts.md))
  * Click **Run Mutation Audit** to run an optional scoped single-file StrykerJS / Stryker.NET audit (see [Supported Coverage & Normalization](../supported-coverage.md#optional-mutation-audits-strykerjs--strykernet))

## Next & Related

* **Previous:** [Priority Queue & Risk Score Breakdown](./priority-queue-and-risk-score.md)
* **Next:** [Targeted Coding-Agent Prompt Export](./export-and-agent-prompts.md)
* [Back to TestBrief README](../../README.md)
