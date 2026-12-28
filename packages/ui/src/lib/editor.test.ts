// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import {
  buildEditorUri,
  buildTestRunCommand,
  EDITOR_SCHEME_STORAGE_KEY,
  formatPathLineRef,
  getStoredEditorScheme,
  setStoredEditorScheme,
} from "./editor";

afterEach(() => {
  window.localStorage.clear();
});

describe("editor URI helpers", () => {
  it("encodes POSIX path segments with spaces and special characters", () => {
    expect(
      buildEditorUri({
        scheme: "vscode",
        workspacePath: "/Users/dev/my repo#1",
        filePath: "src/routes/[id]/order?v=1&x=2%.ts",
        line: 42,
      }),
    ).toBe(
      "vscode://file/Users/dev/my%20repo%231/src/routes/%5Bid%5D/order%3Fv%3D1%26x%3D2%25.ts:42",
    );
  });

  it("supports Windows drive-letter paths with backslashes and spaces", () => {
    expect(
      buildEditorUri({
        scheme: "cursor",
        workspacePath: "C:\\Users\\Dev User\\App Repo",
        filePath: "src\\services\\orders.ts",
        line: 12,
        column: 5,
      }),
    ).toBe("cursor://file/C:/Users/Dev%20User/App%20Repo/src/services/orders.ts:12:5");
  });

  it("supports Windows UNC paths", () => {
    expect(
      buildEditorUri({
        scheme: "vscodium",
        workspacePath: "\\\\server\\dev share\\repo",
        filePath: "src/index.ts",
        line: 3,
      }),
    ).toBe("vscodium://file//server/dev%20share/repo/src/index.ts:3");
  });

  it("returns null when workspacePath is missing for relative files and accepts absolute file paths", () => {
    expect(
      buildEditorUri({
        scheme: "vscode",
        filePath: "src/orders.ts",
        line: 10,
      }),
    ).toBeNull();

    expect(
      buildEditorUri({
        scheme: "vscode",
        filePath: "/abs/path/orders.ts",
      }),
    ).toBe("vscode://file/abs/path/orders.ts");
  });

  it("formats path:line references safely", () => {
    expect(formatPathLineRef("src/orders.ts", 42)).toBe("src/orders.ts:42");
    expect(formatPathLineRef("src/orders.ts", 0)).toBe("src/orders.ts");
    expect(formatPathLineRef("src/orders.ts")).toBe("src/orders.ts");
  });

  it("persists valid editor schemes to localStorage and falls back to vscode", () => {
    expect(getStoredEditorScheme()).toBe("vscode");

    setStoredEditorScheme("cursor");
    expect(window.localStorage.getItem(EDITOR_SCHEME_STORAGE_KEY)).toBe("cursor");
    expect(getStoredEditorScheme()).toBe("cursor");

    window.localStorage.setItem(EDITOR_SCHEME_STORAGE_KEY, "invalid-editor");
    expect(getStoredEditorScheme()).toBe("vscode");
  });
});

describe("buildTestRunCommand", () => {
  it("builds vitest commands for node-ts files and quotes paths with spaces", () => {
    expect(buildTestRunCommand("ts-app/src/orders.test.ts", "node-ts")).toBe(
      "npx vitest run ts-app/src/orders.test.ts",
    );
    expect(buildTestRunCommand("./ts-app/src/my orders.test.ts", "node-ts")).toBe(
      'npx vitest run "ts-app/src/my orders.test.ts"',
    );
  });

  it("builds dotnet filter commands for C# test files and falls back to project path", () => {
    expect(buildTestRunCommand("dotnet-api.Tests/DiscountCalculatorTests.cs", "dotnet")).toBe(
      'dotnet test --filter "FullyQualifiedName~DiscountCalculatorTests"',
    );

    expect(buildTestRunCommand("dotnet-api.Tests/Unit Tests.csproj", "dotnet")).toBe(
      'dotnet test "dotnet-api.Tests/Unit Tests.csproj"',
    );
  });
});
