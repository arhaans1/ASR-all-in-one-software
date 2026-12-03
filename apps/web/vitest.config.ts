import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  // tsconfig keeps JSX for Next ("preserve"); tests that render components need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: { include: ["test/**/*.test.ts"], environment: "node" },
});
