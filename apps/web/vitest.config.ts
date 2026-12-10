import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // The light form's built-in dial codes (scripts/build-form-lite.mjs supplies them to the real build).
      "asr:dial-codes": fileURLToPath(new URL("./test/helpers/dial-codes.ts", import.meta.url)),
    },
  },
  // tsconfig keeps JSX for Next ("preserve"); tests that render components need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  // Tests that build a real database (createTestDb runs every migration) need more than the 10 s default, as in packages/core.
  test: { include: ["test/**/*.test.ts"], environment: "node", testTimeout: 30_000, hookTimeout: 60_000 },
});
