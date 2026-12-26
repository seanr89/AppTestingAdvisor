# Polyglot Sample Fixture (`fixtures/polyglot-sample`)

Standalone dual-ecosystem fixture workspace used to verify **AppTestingAdvisor** across Milestones M1–M3 (ingestion parity, async state-machine demangling, noise exclusions, path rebasing, AST advisories, Risk Score ranking, and single-file mutation testing).

This directory is intentionally **isolated** from the root `pnpm-workspace.yaml`.

## Projects

* **`ts-app/`** — Standalone TypeScript + Vitest + `@vitest/coverage-istanbul` project emitting `coverage-final.json` and `lcov.info`.
* **`dotnet-api/`** — Standalone .NET 9 Web API + xUnit + `coverlet.collector` solution emitting `coverage.cobertura.xml` and `coverage.json`.
* **`golden-reports/`** — Committed baseline coverage artifacts used by parser and end-to-end tests without requiring re-execution.
* **`EXPECTED_GAPS.json`** — Machine-readable manifest of every seeded blind spot, 100%-covered control, and excluded noise file.

## Seeded Scenarios

| Scenario | TypeScript (`ts-app/src/`) | .NET (`dotnet-api/src/DotNetApi/`) |
| :--- | :--- | :--- |
| **(a) Untested error path** | `payment-client.ts` (`processPayment`: `catch` & `.catch()`) | `OrderProcessor.cs` (`ProcessAsync`: async `catch (InvalidOperationException)` + closure) |
| **(b) Partial branch** | `discount-policy.ts` (`calculateDiscount`: `??` & `?:`) | `DiscountCalculator.cs` (`CalculateDiscount`: `??` & `switch` expression) |
| **(c) Zero-coverage public entry point** | `admin-route.ts` (`handlePurgeExpiredOrdersRoute`) | `OrdersController.cs` (`ArchiveOrder`) |
| **(d) Boundary mutant risk (`>=` vs `>`)** | `eligibility.ts` (`isEligible`, tested only with `25`) | `EligibilityService.cs` (`IsEligible`, tested only with `25`) |
| **(e) 100%-covered complex control (`Risk = 0`)** | `pricing-engine.ts` (`computeOrderTotal`) | `PricingEngine.cs` (`ComputeOrderTotal`) |
| **(f) Noise files (must be excluded)** | `types.d.ts`, `index.ts` | `Migrations/Init.cs`, `Sample.Designer.cs`, `Models/OrderDto.cs` |

## Regenerating Golden Reports

```bash
./fixtures/polyglot-sample/regenerate-reports.sh
```
