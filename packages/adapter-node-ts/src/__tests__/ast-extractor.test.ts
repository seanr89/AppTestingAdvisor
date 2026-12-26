import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { extractTypeScriptAst } from "../ast-extractor.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tsAppSrc = path.resolve(__dirname, "../../../../fixtures/polyglot-sample/ts-app/src");

function readFixture(fileName: string): string {
  return readFileSync(path.join(tsAppSrc, fileName), "utf8");
}

describe("extractTypeScriptAst", () => {
  it("extracts symbols, catch, .catch(), and guard paths from payment-client.ts", () => {
    const ast = extractTypeScriptAst(
      "ts-app/src/payment-client.ts",
      readFixture("payment-client.ts"),
    );

    expect(ast.language).toBe("typescript");
    expect(ast.parseErrorCount).toBe(0);
    expect(ast.symbols).toHaveLength(1);

    const sym = ast.symbols[0];
    expect(sym?.name).toBe("processPayment");
    expect(sym?.kind).toBe("function");
    expect(sym?.visibility).toBe("public");
    expect(sym?.isExported).toBe(true);
    expect(sym?.parameters).toEqual(["amountCents", "gateway"]);
    expect(sym?.startLine).toBe(8);
    expect(sym?.endLine).toBe(28);
    // 1 + guard(if) + catch + 2 ternaries = 5
    expect(sym?.cyclomaticComplexity).toBe(5);

    const errorKinds = ast.errorPaths.map((e) => e.kind);
    expect(errorKinds).toContain("guard");
    expect(errorKinds).toContain("promise-catch");
    expect(errorKinds).toContain("catch");

    const promiseCatch = ast.errorPaths.find((e) => e.kind === "promise-catch");
    expect(promiseCatch?.startLine).toBe(18);
    expect(promiseCatch?.endLine).toBe(22);
    expect(promiseCatch?.bodyStartLine).toBe(18);
    expect(promiseCatch?.bodyEndLine).toBe(22);

    const catchBlock = ast.errorPaths.find((e) => e.kind === "catch");
    expect(catchBlock?.startLine).toBe(24);
    expect(catchBlock?.endLine).toBe(27);
  });

  it("extracts nullish coalescing (??) and ternary (?:) branches from discount-policy.ts", () => {
    const ast = extractTypeScriptAst(
      "ts-app/src/discount-policy.ts",
      readFixture("discount-policy.ts"),
    );

    expect(ast.symbols).toHaveLength(1);
    const sym = ast.symbols[0];
    expect(sym?.name).toBe("calculateDiscount");
    expect(sym?.cyclomaticComplexity).toBe(3); // 1 + ?? + ?:

    const nullish = ast.branches.find((b) => b.line === 10);
    expect(nullish?.kind).toBe("nullish");
    expect(nullish?.sharedKind).toBe("nullish-coalescing");
    expect(nullish?.operator).toBe("??");
    expect(nullish?.column).toBe(20); // 1-indexed (matches Istanbul col 19)

    const ternary = ast.branches.find((b) => b.line === 11);
    expect(ternary?.kind).toBe("ternary");
    expect(ternary?.sharedKind).toBe("ternary");
    expect(ternary?.operator).toBe("?:");
    expect(ternary?.column).toBe(21); // 1-indexed (matches Istanbul col 20)
  });

  it("extracts exported handler, guards, and complex control flow across remaining fixtures", () => {
    const adminAst = extractTypeScriptAst(
      "ts-app/src/admin-route.ts",
      readFixture("admin-route.ts"),
    );
    const adminSym = adminAst.symbols.find((s) => s.name === "handlePurgeExpiredOrdersRoute");
    expect(adminSym?.isExported).toBe(true);
    expect(adminSym?.visibility).toBe("public");
    expect(adminSym?.startLine).toBe(9);
    expect(adminSym?.endLine).toBe(27);
    expect(adminAst.errorPaths.filter((e) => e.kind === "guard")).toHaveLength(2);
    expect(adminAst.branches.some((b) => b.operator === "??")).toBe(true);
    expect(adminAst.branches.some((b) => b.operator === "||")).toBe(true);

    const eligAst = extractTypeScriptAst(
      "ts-app/src/eligibility.ts",
      readFixture("eligibility.ts"),
    );
    expect(eligAst.symbols[0]?.name).toBe("isEligible");
    expect(eligAst.symbols[0]?.cyclomaticComplexity).toBe(1);
    expect(eligAst.branches).toHaveLength(0);

    const pricingAst = extractTypeScriptAst(
      "ts-app/src/pricing-engine.ts",
      readFixture("pricing-engine.ts"),
    );
    const pricingSym = pricingAst.symbols[0];
    expect(pricingSym?.name).toBe("computeOrderTotal");
    // 1 + for + 2 non-default cases + 3 ifs + 2 ternaries = 9
    expect(pricingSym?.cyclomaticComplexity).toBe(9);
    expect(pricingAst.branches.find((b) => b.kind === "switch")?.caseCount).toBe(2);
  });

  it("extracts Express/Fastify/Hono routes, Next.js handlers, classes, methods, and optional chains", () => {
    const code = `
export class OrderManager {
  public async submit(user?: { email?: string }) {
    if (!user?.email) {
      throw new Error("Missing email");
    }
    return this.persist(user.email);
  }

  private persist(email: string) {
    return email.length > 0 && email.includes("@");
  }
}

export const helper = (a: number, b: number) => a > 0 || b > 0;

app.get("/api/orders/:id", async (req, res) => {
  return res.json({ id: req.params.id });
});

router.post("/api/orders", (req, res) => {
  return res.status(201).json({ ok: true });
});

hono.delete("/api/orders/:id", (c) => c.text("deleted"));

export async function GET(request: Request) {
  return new Response(request.url);
}
`;

    const ast = extractTypeScriptAst("src/routes.ts", code);
    expect(ast.parseErrorCount).toBe(0);

    const byName = new Map(ast.symbols.map((s) => [s.name, s]));

    expect(byName.get("OrderManager")?.kind).toBe("class");
    expect(byName.get("OrderManager")?.visibility).toBe("public");

    expect(byName.get("submit")?.kind).toBe("method");
    expect(byName.get("submit")?.visibility).toBe("public");
    expect(byName.get("submit")?.parentName).toBe("OrderManager");

    expect(byName.get("persist")?.kind).toBe("method");
    expect(byName.get("persist")?.visibility).toBe("internal");
    expect(byName.get("persist")?.parentName).toBe("OrderManager");

    expect(byName.get("helper")?.kind).toBe("function");
    expect(byName.get("helper")?.isExported).toBe(true);

    const getEndpoint = byName.get("GET /api/orders/:id");
    expect(getEndpoint?.kind).toBe("endpoint");
    expect(getEndpoint?.visibility).toBe("public");
    expect(getEndpoint?.isEndpoint).toBe(true);
    expect(getEndpoint?.route).toBe("/api/orders/:id");
    expect(getEndpoint?.httpMethod).toBe("GET");

    expect(byName.get("POST /api/orders")?.kind).toBe("endpoint");
    expect(byName.get("DELETE /api/orders/:id")?.kind).toBe("endpoint");
    expect(byName.get("GET")?.kind).toBe("endpoint");
    expect(byName.get("GET")?.visibility).toBe("public");

    expect(ast.branches.some((b) => b.operator === "?.")).toBe(true);
    expect(ast.branches.some((b) => b.operator === "&&")).toBe(true);
    expect(ast.branches.some((b) => b.operator === "||")).toBe(true);
    expect(ast.errorPaths.some((e) => e.kind === "throw")).toBe(true);
  });
});
