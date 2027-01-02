import "server-only";
import { isMemberBlocked, MEMBER_BLOCKED_MESSAGE, storageLimitMessage, UserFacingError } from "@asr/core";
import * as Sentry from "@sentry/nextjs";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import { forgetDashboards } from "./dashboard-cache";
import { REQUEST_PATH_HEADER } from "./hosts";
import { appMainOrigin, isPagesHost } from "./pages-origin";

export type ActionState = { error?: string; code?: string; ref?: string; ok?: boolean; at?: number; link?: string; message?: string } | undefined;

/**
 * Runs a server action body and turns expected errors into a message for the form. Each run is a
 * Sentry server-action span; unexpected errors are reported (the person only sees a generic message).
 */
export async function runAction(fn: () => Promise<void | Partial<NonNullable<ActionState>>>, name = "serverAction"): Promise<ActionState> {
  const { headers } = await import("next/headers");
  const requestHeaders = await headers();
  return Sentry.withServerActionInstrumentation(name, { headers: requestHeaders }, async () => {
    try {
      const extra = await fn();
      return { ok: true, at: Date.now(), ...(extra ?? {}) };
    } catch (error) {
      unstable_rethrow(error); // let redirect()/notFound() through
      if (error instanceof UserFacingError) return { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.ref ? { ref: error.ref } : {}) };
      if (error instanceof ZodError) return { error: error.issues[0]?.message ?? "Check the form and try again." };
      if (isMemberBlocked(error)) return { error: MEMBER_BLOCKED_MESSAGE };
      const full = storageLimitMessage(error);
      if (full) return { error: full };
      console.error(error);
      Sentry.captureException(error, { tags: { kind: "server_action" } });
      return { error: "Something went wrong. Please try again." };
    } finally {
      // Whatever the action changed in the account shows on its Dashboard straight away.
      forgetDashboards(requestHeaders.get(REQUEST_PATH_HEADER));
    }
  });
}

/**
 * One text field of a submitted form ("" when missing). A server action is a public endpoint: a request built by hand
 * (not from our forms) can send no form at all or something else in its place, so that reads as empty fields here and
 * the action answers with its usual "Enter a valid email" rather than failing with a 500.
 */
export function formText(form: FormData | undefined, key: string): string {
  if (!(form instanceof FormData)) return "";
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}

/** Absolute origin of the current request (for links we hand out, e.g. invitations). */
export async function requestOrigin(): Promise<string> {
  const { headers } = await import("next/headers");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  // Checkouts started from the isolated pages host come back to the app's own address (docs/FUNNELS.md "The pages host").
  if (isPagesHost(host.split(":")[0]!.toLowerCase())) return appMainOrigin() ?? `${proto}://${host}`;
  return `${proto}://${host}`;
}

export type DataResult<T> = { ok: true; data: T } | { ok?: false; error: string; code?: string; ref?: string };

/** Like runAction, for actions called from client code that need a value back. */
export async function runDataAction<T>(fn: () => Promise<T>, name = "serverAction"): Promise<DataResult<T>> {
  let result: T | undefined;
  const state = await runAction(async () => {
    result = await fn();
  }, name);
  return state?.error ? { error: state.error, code: state.code, ref: state.ref } : { ok: true, data: result as T };
}
