import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    // One module context for all files: importing the app's modules again for every file cost about a
    // third of the run. setup-env.ts and the unstub options keep each file's environment and globals clean.
    isolate: false,
    setupFiles: ["test/setup-env.ts"],
    unstubEnvs: true,
    unstubGlobals: true,
  },
});
