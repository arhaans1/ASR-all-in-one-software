// Test files share one module context (isolate: false in vitest.config.ts), so give each file the
// environment the run started with: settings one file sets (APP_URL, SES keys…) must not leak into the next.
const g = globalThis as { __asrBaseEnv?: Record<string, string | undefined> };
const base = (g.__asrBaseEnv ??= { ...process.env });
for (const key of Object.keys(process.env)) if (!(key in base)) delete process.env[key];
Object.assign(process.env, base);
