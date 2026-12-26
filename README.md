# AppTestingAdvisor

A local-first engineering workbench (CLI + Browser Web GUI) that reviews **Node.js / TypeScript** and **.NET (C#)** applications, identifies high-risk testing blind spots (untested error paths, partial branches, zero-coverage entry points, and surviving boundary mutants), and generates actionable test advisories and targeted coding-agent prompts.

## Documentation

* **[Architecture & Design Specification](./test-coverage-application-review-gui-design.md)** — Core assumptions, Web vs. Desktop shell architecture, Normalized Analysis Model, Node/TS & .NET adapters, symbol-first Risk Score math, and V1–V2 advisory rules.
* **[Implementation Order & Ticket Roadmap](./docs/IMPLEMENTATION_ORDER.md)** — Milestone gates (`M0`–`M3`), Mermaid dependency DAG, parallel execution waves, and full specifications for tickets `T1`–`T18`.
