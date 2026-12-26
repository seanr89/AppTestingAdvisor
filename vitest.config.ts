import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/*/src/**/*.test.{ts,tsx}",
      "packages/*/test/**/*.test.{ts,tsx}",
      "packages/*/tests/**/*.test.{ts,tsx}",
    ],
    exclude: ["**/node_modules/**", "**/dist/**", "fixtures/**"],
    passWithNoTests: true,
    environment: "node",
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "json"],
      exclude: [
        "**/node_modules/**",
        "**/dist/**",
        "fixtures/**",
        "**/*.d.ts",
        "**/*.test.{ts,tsx}",
      ],
    },
  },
});
