import "server-only";
import { clientOrigins, getSubAccountAccess, isMemberBlocked, MEMBER_BLOCKED_MESSAGE, UserFacingError, type ClientOrigins, type SubAccountAccess } from "@asr/core";
import { getDatabase, withService, withUser, type UserClaims, type UserTx } from "@asr/db";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * Who the MCP session acts as. Everything runs as this person (row-level security applies), so an
 * app reaches exactly what they can: a client user's own account, an agency's client accounts, or
 * everything for a super admin.
 */
export type McpIdentity = { userId: string; /** Old access keys are tied to one client account. */ fixedSubAccountId?: string; /** An AI agent in the app works with the signed-in person's own verified claims. */ claims?: UserClaims };

export type McpCtx = {
  userId: string;
  origin: string;
  as: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  service: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  /**
   * Where a client account's own audience links open (client-origin.ts): its working domain, else this address. For links
   * people send or share (booking, checkout, forms, documents); links to the app's own screens use `origin`.
   */
  audience: (subAccountId: string) => Promise<ClientOrigins>;
  /** The client account a tool works in (checked against the person's access). */
  account: (subAccountId?: string) => Promise<SubAccountAccess & { scope: { agencyId: string; subAccountId: string; userId: string } }>;
  fixedSubAccountId?: string;
};

export function makeCtx(identity: McpIdentity, origin: string): McpCtx {
  const db = getDatabase();
  // The account the tools were last asked about: only makes its reads faster (withUser's `pageAccount`).
  let working = identity.fixedSubAccountId;
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(db, identity.claims ?? { sub: identity.userId, role: "authenticated" }, fn, working);
  return {
    userId: identity.userId,
    origin,
    audience: (subAccountId) => as((tx) => clientOrigins(tx, subAccountId, { preferred: origin })),
    fixedSubAccountId: identity.fixedSubAccountId,
    as,
    service: <T>(fn: (tx: UserTx) => Promise<T>) => withService(db, fn),
    async account(subAccountId) {
      const id = identity.fixedSubAccountId ?? subAccountId;
      if (!id) throw new UserFacingError("Pass sub_account_id (call list_workspaces to see the client accounts you can use).");
      if (identity.fixedSubAccountId && subAccountId && subAccountId !== identity.fixedSubAccountId) throw new UserFacingError("This access key only works in its own client account.");
      working = id;
      const access = await as((tx) => getSubAccountAccess(tx, identity.userId, id));
      if (!access) throw new UserFacingError("You don't have access to that client account.");
      // Locked until onboarding is complete (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the client's own people
      // have Client onboarding only (the database refuses the rest; this gives tools the same picture).
      if (access.onboardingLocked) {
        access.modules = access.modules.filter((m) => m === "onboarding");
        access.permissions = access.permissions.filter((k) => k.startsWith("onboarding."));
      }
      return { ...access, scope: { agencyId: access.agency.id, subAccountId: id, userId: identity.userId } };
    },
  };
}

/** Every client-account tool takes this (optional for single-account keys). */
export const subArg = { sub_account_id: z.uuid().optional().describe("Client account id from list_workspaces") };

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function fail(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

export type ToolFn = <S extends z.ZodRawShape>(
  name: string,
  description: string,
  input: S,
  run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  /** strict: unknown arguments are refused (named in the error) instead of silently dropped. */
  opts?: { readOnly?: boolean; destructive?: boolean; strict?: boolean },
) => void;

export function toolRegistrar(server: McpServer): ToolFn {
  return (name, description, input, run, opts = {}) =>
    server.registerTool(
      name,
      { description, inputSchema: opts.strict ? z.strictObject(input) : input, annotations: { readOnlyHint: !!opts.readOnly, destructiveHint: !!opts.destructive, openWorldHint: false } },
      (async (args: never) => {
        try {
          return ok(await run(args));
        } catch (error) {
          if (error instanceof UserFacingError) return fail(error.message);
          if (error instanceof z.ZodError) return fail(`Invalid input: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
          const code = (error as { cause?: { code?: string } }).cause?.code;
          if (code === "42501") return fail("Your role doesn't allow that here.");
          if (isMemberBlocked(error)) return fail(MEMBER_BLOCKED_MESSAGE);
          console.error("mcp tool error", name, error);
          return fail("Something went wrong on our side. Try again.");
        }
      }) as never,
    );
}

export const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
