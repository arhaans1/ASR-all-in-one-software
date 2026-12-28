import "server-only";
import { whatsAppOtpAvailable, type OtpDb, type OtpPlace } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { headers } from "next/headers";
import { cache } from "react";
import { appDomainBrand } from "./app-domain";
import { requestHost } from "./hosts";
import { asUser } from "./session";

/**
 * Which WhatsApp number sign-in codes go from (docs/ARCHITECTURE.md "An agency's own WhatsApp number for codes"): on an
 * agency's own app address and in its client accounts' member portals, the agency's own number when it's ready, else
 * the platform's.
 */
export const otpService: OtpDb["service"] = (fn) => withService(getDatabase(), fn);
export const otpDb: OtpDb = { asUser: (fn) => asUser((tx) => fn(tx)), service: otpService };

/** The agency whose own app address this request came to; null on the app's main address. */
export const requestAgency = cache(async (): Promise<string | null> => (await appDomainBrand(requestHost(await headers())))?.agencyId ?? null);

/** Whether WhatsApp codes are offered: the platform's number is on, or this agency's own is ready. */
export const whatsAppCodesOffered = (place: OtpPlace | null) => whatsAppOtpAvailable(otpService, place);

/** The same for the app's own sign-in (/login, Sign-in & security), by the address the request came to. */
export const appWhatsAppCodes = cache(async (): Promise<{ on: boolean; agencyId: string | null }> => {
  const agencyId = await requestAgency();
  return { agencyId, on: await whatsAppCodesOffered(agencyId ? { agencyId } : null) };
});
