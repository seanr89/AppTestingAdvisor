# `@ata/adapter-node-ts`

Node.js / TypeScript adapter for **AppTestingAdvisor**.

## Modules

* `istanbul-parser.ts` — Parses Istanbul `coverage-final.json` preserving exact `branchMap` line/column spans and branch kinds.
* `lcov-parser.ts` — Parses `lcov.info` (`SF`, `DA`, `BRDA`, `FN`, `FNDA`, `end_of_record`).
* `cobertura-parser.ts` — Zero-dependency Cobertura XML parser.
* `coverage-resolver.ts` — Merges monorepo/sharded reports with `istanbul-json > lcov > cobertura-xml` precedence.
* `ast-extractor.ts` — Single-pass TypeScript Compiler API (`ts.createSourceFile`, `typescript@^5.9.3`) extractor for symbols, Express/Fastify/Hono/Next.js routes, cyclomatic complexity, `catch`/`throw`/`.catch()`/guards, and branch expressions.
* `coverage-reconciler.ts` — Reconciles AST nodes against coverage spans and emits `SymbolRecord`-compatible data.
* `stryker-adapter.ts` — StrykerJS `mutation.json` parser, availability check (with install hint), and scoped single-file runner (`spawn(..., { shell: false })`).
