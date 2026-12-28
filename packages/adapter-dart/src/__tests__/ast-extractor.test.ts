import { describe, expect, it } from "vitest";
import { extractDartAst } from "../ast-extractor.js";
import { analyzeDartFiles } from "../coverage-reconciler.js";
import { parseDartLcov } from "../lcov-parser.js";

const SAMPLE_DART = `class BillingService {
  double applyDiscount(double amount, String? couponCode) {
    if (amount < 0) {
      throw ArgumentError('Amount cannot be negative');
    }
    if (couponCode == 'SAVE20' && amount > 10) {
      return amount * 0.8;
    }
    return amount;
  }

  Future<String> _chargeInternal(String cardToken) async {
    try {
      return await Future.value('ok').catchError((_) => 'fallback');
    } on FormatException catch (e) {
      throw Exception('bad format: $e');
    }
  }
}

String helper(String? name) => name ?? 'anon';
`;

describe("extractDartAst & analyzeDartFiles", () => {
  it("extracts classes, public/private methods, top-level functions, complexity, and error paths", () => {
    const ast = extractDartAst("lib/billing_service.dart", SAMPLE_DART);
    const names = ast.symbols.map((s) => s.name);

    expect(names).toContain("BillingService");
    expect(names).toContain("applyDiscount");
    expect(names).toContain("_chargeInternal");
    expect(names).toContain("helper");

    const applyDiscount = ast.symbols.find((s) => s.name === "applyDiscount");
    expect(applyDiscount?.visibility).toBe("public");
    expect(applyDiscount?.isExported).toBe(true);
    expect(applyDiscount?.parentName).toBe("BillingService");
    expect(applyDiscount?.cyclomaticComplexity).toBeGreaterThanOrEqual(4);

    const internal = ast.symbols.find((s) => s.name === "_chargeInternal");
    expect(internal?.visibility).toBe("private");
    expect(internal?.isExported).toBe(false);

    expect(ast.errorPaths.some((e) => e.kind === "throw")).toBe(true);
    expect(
      ast.errorPaths.some((e) => e.kind === "catch" && e.exceptionType === "FormatException"),
    ).toBe(true);
    expect(ast.errorPaths.some((e) => e.kind === "promise-catch")).toBe(true);
    expect(ast.errorPaths.some((e) => e.kind === "guard")).toBe(true);
  });

  it("reconciles AST symbols and uncovered error paths with line-only LCOV", () => {
    const lcov = parseDartLcov(
      [
        "SF:lib/billing_service.dart",
        "DA:2,1",
        "DA:3,1",
        "DA:4,0",
        "DA:6,1",
        "DA:7,0",
        "DA:9,1",
        "DA:12,0",
        "DA:15,0",
        "DA:16,0",
        "end_of_record",
      ].join("\n"),
    );

    const coverageMap = new Map(lcov.files.map((f) => [f.path, f]));
    const [reconciled] = analyzeDartFiles(
      [{ filePath: "lib/billing_service.dart", sourceText: SAMPLE_DART }],
      coverageMap,
    );

    expect(reconciled).toBeDefined();
    expect(reconciled?.hasBranchRecords).toBe(false);
    expect(reconciled?.uncoveredErrorPaths.length).toBeGreaterThanOrEqual(2);
    const applyDiscount = reconciled?.symbols.find((s) => s.name === "applyDiscount");
    expect(applyDiscount?.uncoveredErrorPaths.length).toBeGreaterThanOrEqual(1);
  });
});
