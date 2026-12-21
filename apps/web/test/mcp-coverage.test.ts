import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_IN_MCP } from "./mcp-coverage-allowlist";

// Every UI action should be operable through the MCP connector. This scans the app's server actions ("use server"
// files) for the @asr/core functions they call and checks each one is also used by an MCP tool (src/lib/mcp), or is
// listed in mcp-coverage-allowlist.ts with the reason it isn't. Adding a server action that calls a new core function
// therefore needs a tool, or an allowlist line saying why not.

const SRC = join(__dirname, "../src");

/** Pages with no team member behind them: the student portal, signed public links, OAuth, invites and sign-in. */
const NO_TEAM_MEMBER = [
  "app/learn/",
  "app/doc/",
  "app/book/manage/",
  "app/rate/",
  "app/billing-details/",
  "app/invite/",
  "app/oauth/",
  "app/auth/",
  "app/login/",
  "app/account/security/",
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Named value imports from @asr/core (type-only imports and capitalised names, i.e. constants and classes, skipped). */
function coreFunctions(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/import\s*(type\s*)?\{([^}]*)\}\s*from\s*"@asr\/core"/g)) {
    if (m[1]) continue;
    for (const raw of m[2]!.split(",")) {
      const part = raw.trim();
      if (!part || part.startsWith("type ")) continue;
      const name = part.split(/\s+as\s+/)[0]!.trim();
      if (/^[a-z]/.test(name)) out.push(name);
    }
  }
  return out;
}

const rel = (path: string) => relative(SRC, path).split(sep).join("/");
const actionFiles = [...files(join(SRC, "app")), ...files(join(SRC, "lib"))]
  .filter((f) => /^\s*["']use server["']/.test(readFileSync(f, "utf8")))
  .filter((f) => !NO_TEAM_MEMBER.some((p) => rel(f).startsWith(p)));
const mcpText = files(join(SRC, "lib/mcp"))
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");
const usedByMcp = (name: string) => new RegExp(`\\b${name}\\b`).test(mcpText);

const actions = new Map<string, string[]>();
for (const f of actionFiles) for (const name of coreFunctions(readFileSync(f, "utf8"))) actions.set(name, [...(actions.get(name) ?? []), rel(f)]);

describe("MCP covers the app's actions", () => {
  it("finds the app's server actions", () => {
    expect(actionFiles.length).toBeGreaterThan(50);
    expect(actions.size).toBeGreaterThan(300);
  });

  it("uses every core function a server action calls in an MCP tool, or says why not", () => {
    const missing = [...actions]
      .filter(([name]) => !usedByMcp(name) && !(name in NOT_IN_MCP))
      .map(([name, where]) => `${name} (${where.join(", ")})`)
      .sort();
    expect(missing, "Add an MCP tool (src/lib/mcp) for these, or a line in test/mcp-coverage-allowlist.ts saying why not").toEqual([]);
  });

  it("keeps the allowlist current", () => {
    const stale = Object.keys(NOT_IN_MCP)
      .filter((name) => usedByMcp(name) || !actions.has(name))
      .sort();
    expect(stale, "These are now used by an MCP tool or no longer called by a server action: remove them from the allowlist").toEqual([]);
  });
});
