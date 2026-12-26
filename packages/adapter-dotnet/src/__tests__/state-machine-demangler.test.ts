import { describe, expect, it } from "vitest";
import {
  demangleDotNetSymbol,
  demangleDotNetTypeName,
  foldDotNetMethodEntries,
  parseCoverletMethodKey,
} from "../state-machine-demangler.js";

describe("parseCoverletMethodKey", () => {
  it("parses standard and compiler-generated Coverlet method keys", () => {
    expect(
      parseCoverletMethodKey(
        "System.Decimal DotNetApi.DiscountCalculator::CalculateDiscount(System.Decimal,System.String)",
      ),
    ).toEqual({
      returnType: "System.Decimal",
      className: "DotNetApi.DiscountCalculator",
      methodName: "CalculateDiscount",
      signature: "(System.Decimal,System.String)",
    });

    expect(
      parseCoverletMethodKey("System.Void DotNetApi.OrderProcessor/<ProcessAsync>d__0::MoveNext()"),
    ).toEqual({
      returnType: "System.Void",
      className: "DotNetApi.OrderProcessor/<ProcessAsync>d__0",
      methodName: "MoveNext",
      signature: "()",
    });

    expect(parseCoverletMethodKey("NotAValidKey")).toBeNull();
  });
});

describe("demangleDotNetSymbol", () => {
  it("demangles async state machines with slash separator", () => {
    const result = demangleDotNetSymbol("DotNetApi.OrderProcessor/<ProcessAsync>d__0", "MoveNext");
    expect(result).toMatchObject({
      declaringType: "DotNetApi.OrderProcessor",
      shortTypeName: "OrderProcessor",
      methodName: "ProcessAsync",
      displayName: "OrderProcessor.ProcessAsync",
      fullName: "DotNetApi.OrderProcessor.ProcessAsync",
      isCompilerGenerated: true,
      compilerGeneratedKind: "async-state-machine",
    });
  });

  it("demangles iterator state machines with plus separator", () => {
    const result = demangleDotNetSymbol("OrderProcessor+<GetItems>d__3", "MoveNext");
    expect(result).toMatchObject({
      declaringType: "OrderProcessor",
      shortTypeName: "OrderProcessor",
      methodName: "GetItems",
      displayName: "OrderProcessor.GetItems",
      isCompilerGenerated: true,
      compilerGeneratedKind: "iterator-state-machine",
    });
  });

  it("demangles display classes and closures back to their declaring parent method", () => {
    expect(
      demangleDotNetSymbol("DotNetApi.OrderProcessor/<>c__DisplayClass0_0", "<ProcessAsync>b__0"),
    ).toMatchObject({
      declaringType: "DotNetApi.OrderProcessor",
      shortTypeName: "OrderProcessor",
      methodName: "ProcessAsync",
      displayName: "OrderProcessor.ProcessAsync",
      fullName: "DotNetApi.OrderProcessor.ProcessAsync",
      isCompilerGenerated: true,
      compilerGeneratedKind: "display-class",
    });

    expect(demangleDotNetTypeName("DotNetApi.OrderProcessor/<>c", "<ProcessAsync>b__0_1")).toBe(
      "OrderProcessor.ProcessAsync",
    );
  });

  it("demangles combined state-machine/MoveNext names with no outer class", () => {
    const result = demangleDotNetSymbol("<FooAsync>d__12/MoveNext");
    expect(result).toMatchObject({
      declaringType: "",
      shortTypeName: "",
      methodName: "FooAsync",
      displayName: "FooAsync",
      isCompilerGenerated: true,
      compilerGeneratedKind: "async-state-machine",
    });
  });

  it("demangles local functions back to their declaring parent method", () => {
    expect(demangleDotNetSymbol("Program", "<Main>g__Helper|0_0")).toMatchObject({
      declaringType: "Program",
      shortTypeName: "Program",
      methodName: "Main",
      displayName: "Program.Main",
      isCompilerGenerated: true,
      compilerGeneratedKind: "local-function",
    });
  });

  it("demangles nested async state machines inside display classes", () => {
    const result = demangleDotNetSymbol(
      "DotNetApi.OrderProcessor/<>c__DisplayClass0_0/<<ProcessAsync>b__0>d",
      "MoveNext",
    );
    expect(result).toMatchObject({
      declaringType: "DotNetApi.OrderProcessor",
      shortTypeName: "OrderProcessor",
      methodName: "ProcessAsync",
      displayName: "OrderProcessor.ProcessAsync",
      isCompilerGenerated: true,
    });
  });

  it("normalizes explicit interface state-machine method names", () => {
    const result = demangleDotNetSymbol("OrderProcessor/<System-IDisposable-Dispose>d__2");
    expect(result.displayName).toBe("OrderProcessor.Dispose");
    expect(result.isCompilerGenerated).toBe(true);
  });

  it("leaves regular types and methods unmarked as compiler-generated", () => {
    expect(demangleDotNetSymbol("DotNetApi.DiscountCalculator", "CalculateDiscount")).toMatchObject(
      {
        declaringType: "DotNetApi.DiscountCalculator",
        shortTypeName: "DiscountCalculator",
        methodName: "CalculateDiscount",
        displayName: "DiscountCalculator.CalculateDiscount",
        fullName: "DotNetApi.DiscountCalculator.CalculateDiscount",
        isCompilerGenerated: false,
      },
    );
  });
});

describe("foldDotNetMethodEntries", () => {
  it("folds shared lines and branches across state-machine and outer entries without double-counting", () => {
    const folded = foldDotNetMethodEntries(
      [
        {
          className: "DotNetApi.OrderProcessor/<ProcessAsync>d__0",
          methodName: "MoveNext",
          complexity: 3,
          lineHits: { 24: 3, 25: 3, 43: 0, 44: 0 },
          branchPoints: [
            { line: 25, offset: 40, path: 0, hits: 1, coveredArms: 1, totalArms: 1 },
            { line: 25, offset: 40, path: 1, hits: 2, coveredArms: 1, totalArms: 1 },
          ],
        },
        {
          className: "DotNetApi.OrderProcessor/<>c__DisplayClass0_0",
          methodName: "<ProcessAsync>b__0",
          complexity: 1,
          lineHits: { 24: 1, 31: 4 },
          branchPoints: [{ line: 25, offset: 40, path: 0, hits: 2, coveredArms: 1, totalArms: 1 }],
        },
      ],
      "sum",
    );

    expect(folded.methods).toHaveLength(1);
    const method = folded.methods[0];
    expect(method?.displayName).toBe("OrderProcessor.ProcessAsync");
    expect(method?.isDemangled).toBe(true);
    expect(method?.originalEntries).toEqual([
      "DotNetApi.OrderProcessor/<ProcessAsync>d__0::MoveNext",
      "DotNetApi.OrderProcessor/<>c__DisplayClass0_0::<ProcessAsync>b__0",
    ]);
    // Shared line 24 summed without duplicating valid line count (24, 25, 31, 43, 44 => 5 lines)
    expect(method?.totalLines).toBe(5);
    expect(method?.coveredLines).toEqual([24, 25, 31]);
    expect(method?.uncoveredLines).toEqual([43, 44]);
    expect(method?.lineHits[24]).toBe(4);
    expect(method?.lineHits[31]).toBe(4);
    // Shared branch point (25, offset 40, path 0) summed without duplicating total arms (2, not 3)
    expect(method?.totalBranches).toBe(2);
    expect(method?.coveredBranches).toBe(2);
    expect(method?.branches[0]?.hits).toEqual([3, 2]);
    expect(folded.complexity).toBe(4);
  });

  it("supports max hit merge strategy", () => {
    const folded = foldDotNetMethodEntries(
      [
        {
          className: "Demo.Service",
          methodName: "Run",
          lineHits: { 10: 2, 11: 0 },
          branchPoints: [],
        },
        {
          className: "Demo.Service/<Run>d__0",
          methodName: "MoveNext",
          lineHits: { 10: 5, 11: 1 },
          branchPoints: [],
        },
      ],
      "max",
    );

    expect(folded.methods[0]?.lineHits).toEqual({ 10: 5, 11: 1 });
    expect(folded.methods[0]?.totalLines).toBe(2);
  });
});
