# `tools/dotnet-ast-analyzer`

Lightweight batch C# syntax analyzer powered by `Microsoft.CodeAnalysis.CSharp` (`5.0.0`) using pure `CSharpSyntaxTree.ParseText`—no MSBuild workspace loading or NuGet restore of target repositories is required.

## Build

Targets `net9.0` with `<RollForward>Major</RollForward>` (runs on both .NET 9 and .NET 10 SDKs) and `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>`.

```bash
dotnet build tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj --nologo
# or: make build-analyzer
```

## Protocol

Reads a single JSON request on `stdin`:

```json
{ "files": ["/abs/path/to/OrderProcessor.cs", "/abs/path/to/DiscountCalculator.cs"] }
```

Writes a single camelCase JSON response on `stdout`:

```json
{ "version": "1", "elapsedMs": 12.4, "files": [...], "errors": [] }
```

Extracts classes, records (`isAutoPropertyDto`), methods, constructors, visibility, ASP.NET Controller `[Http*]` actions, Minimal API `Map*` calls, cyclomatic complexity, `catch`/`throw`/guard error paths, and branch nodes (`if`, `ternary`, `logical`, `nullish`, `switch`, `pattern`, `guard`, `catch`) with 1-indexed line/column spans.
