# Priority Queue & Risk Score Breakdown

The **Priority Queue** is the main triage view in TestBrief. It ranks source files so you can focus on the highest-risk testing blind spots first instead of chasing raw coverage percentages.

![Priority Queue with the Risk Breakdown popover showing exact factor multipliers for a high-risk TypeScript export](../images/priority-queue-risk-breakdown.png)

## What You See

* **KPI Strip** — Summarizes workspace coverage, risk totals, and active report status at a glance.
* **Risk-Ranked Table** — Files are sorted by `riskScore` descending by default, displaying each file's top advisory, max cyclomatic complexity (`Max CC`), 90-day Git churn (`Churn (90d)`), and stale-report indicator (`Stale`).
* **All Files vs. Git Diff Only** — Switch in the top bar between inspecting the entire repository or only files touched in the current Git diff.
* **Stale-Report Badges** — Flags files whose source `mtime` is newer than the coverage report `mtime` so you know when to re-run tests before trusting the numbers.
* **Analysis Warnings & Report Diagnostics** — Expand the warnings indicator to inspect non-fatal parser warnings, path-rebasing notes, and report diagnostics (such as missing optional SDKs or skipped reports).
* **Risk Breakdown Popover** — Hover or focus any score badge to inspect the exact multipliers that produced that symbol's score.

## Risk Score Formula

TestBrief uses a **symbol-first, log-damped Risk Score** defined in [`packages/shared/src/risk.ts`](../../packages/shared/src/risk.ts):

```text
SymbolRisk = gapFactor × complexityFactor × churnWeight × visibilityWeight
```

Where:

* **`gapFactor`**
  ```text
  uncoveredBranches
    + 0.5 × (uncoveredLines > 0 ? 1 : 0)
    + 2.0 × (isZeroCoveragePublic ? 1 : 0)
    + 1.5 × survivingMutants
  ```
* **`complexityFactor`** — `log2(1 + cyclomaticComplexity)`
* **`churnWeight`** — `1.0 + ln(1 + commits90d) + (inCurrentDiff ? 0.75 : 0)`
  * Untouched legacy blind spots (`commits90d === 0`) keep `churnWeight = 1.0` so risky old code is never zeroed out.
* **`visibilityWeight`** — `1.25` for `public` symbols, `1.0` otherwise.

### Strict Zero Invariant

If a symbol has **`0` uncovered lines**, **`0` uncovered branches**, and **`0` surviving mutants**, its `riskScore` is **strictly `0`** (with `gapFactor = 0`). Thoroughly tested complex code never pollutes your triage queue.

### File-Level Rollup

Files roll up their symbol scores so one high-risk function surfaces immediately while additional uncovered symbols still contribute:

```text
FileRisk(f) = max(scores) + 0.25 × sum(rest)
```

If all symbols score `0`, the file scores `0`.

## Next & Related

* **Next:** [Split Source Inspector & Grouped Advisory Panel](./source-inspector-and-advisories.md)
* [Back to TestBrief README](../../README.md)
* [Supported Coverage & Normalization](../supported-coverage.md)
