import "server-only";
import { UserFacingError } from "@asr/core";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";

export type ActionState = { error?: string; ok?: boolean; at?: number } | undefined;

/** Runs a server action body and turns expected errors into a message for the form. */
export async function runAction(fn: () => Promise<void>): Promise<ActionState> {
  try {
    await fn();
    return { ok: true, at: Date.now() };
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
