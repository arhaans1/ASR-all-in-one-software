import "server-only";
import { clientOrigins, type ClientOrigins } from "@asr/core";
import { requestOrigin } from "./actions";
import { asUser } from "./session";

/**
 * Where a client account's own audience links open (packages/core/src/client-origin.ts), for links the team copies, opens
 * or shares from the app: the account's working domain, else the address the team member is on. Read as the signed-in
 * person. Links to the app's own screens keep requestOrigin().
 */
export async function audienceOrigins(subAccountId: string): Promise<ClientOrigins> {
  const preferred = await requestOrigin();
  return asUser((tx) => clientOrigins(tx, subAccountId, { preferred }));
}

export async function audienceOrigin(subAccountId: string): Promise<string> {
  return (await audienceOrigins(subAccountId)).links ?? (await requestOrigin());
}
