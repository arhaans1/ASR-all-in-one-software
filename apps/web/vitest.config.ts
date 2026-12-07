import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // tsconfig keeps JSX for Next ("preserve"); tests that render components need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  // Tests that create a database (createTestDb) need longer than the 10 s default under CI load, as in packages/core.
  test: { include: ["test/**/*.test.ts"], environment: "node", hookTimeout: 60_000 },
});
