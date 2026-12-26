# `@ata/adapter-dotnet`

.NET (C#) adapter for **AppTestingAdvisor**.

## Modules

* `cobertura-parser.ts` — Zero-dependency Coverlet Cobertura XML parser (`<sources>`, `<class>`, `<methods>`, `<lines>`, `<conditions>`).
* `coverlet-json-parser.ts` — Coverlet JSON (`coverage.json`) parser.
* `state-machine-demangler.ts` — Folds compiler-generated C# async/iterator state machines (`<MethodAsync>d__N`), closure/display classes (`<>c__DisplayClass*`), lambdas, and local functions back into their declaring parent methods without double-counting lines or branches.
* `coverage-aggregator.ts` — Multi-project `.sln` and mixed-format report aggregator.
* `roslyn-bridge.ts` — Batch stdin/stdout bridge invoking `tools/dotnet-ast-analyzer` (`spawn(..., { shell: false })`) with graceful availability detection.
* `coverage-reconciler.ts` — Reconciles Roslyn AST symbols, Controller/Minimal API endpoints, `catch`/`throw`/guards, and branch nodes against demangled coverage.
* `stryker-adapter.ts` — Stryker.NET JSON report parser, local/global tool availability check, and scoped single-file runner (`shell: false`).
