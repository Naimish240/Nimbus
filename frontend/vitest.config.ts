import { defineConfig } from "vitest/config";

// Pure-logic tests only (colour ramps, volume layers' maths, API helpers). No DOM or browser.
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
