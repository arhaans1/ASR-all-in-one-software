import "server-only";
import { UserFacingError } from "@asr/core";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";

export type ActionState = { error?: string; ok?: boolean; at?: number; link?: string; message?: string } | undefined;

/** Runs a server action body and turns expected errors into a message for the form. */
export async function runAction(fn: () => Promise<void | Partial<NonNullable<ActionState>>>): Promise<ActionState> {
  try {
    const extra = await fn();
    return { ok: true, at: Date.now(), ...(extra ?? {}) };
  } catch (error) {
    unstable_rethrow(error); // let redirect()/notFound() through
    if (error instanceof UserFacingError) return { error: error.message };
    if (error instanceof ZodError) return { error: error.issues[0]?.message ?? "Check the form and try again." };
    console.error(error);
    return { error: "Something went wrong. Please try again." };
  }
}

export function formText(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}

/** Absolute origin of the current request (for links we hand out, e.g. invitations). */
export async function requestOrigin(): Promise<string> {
  const { headers } = await import("next/headers");
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export type DataResult<T> = { ok: true; data: T } | { ok?: false; error: string };

/** Like runAction, for actions called from client code that need a value back. */
export async function runDataAction<T>(fn: () => Promise<T>): Promise<DataResult<T>> {
  let result: T | undefined;
  const state = await runAction(async () => {
    result = await fn();
  });
  return state?.error ? { error: state.error } : { ok: true, data: result as T };
}
