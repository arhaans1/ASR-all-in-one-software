"use server";

import { respondToDocument, startDocumentPayment, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requestOrigin } from "@/lib/actions";

export type RespondState = { error?: string; status?: string } | null;

/** The client accepts (signs) or declines; the link's signature is checked again before anything changes. */
export async function respondAction(token: string, _: RespondState, form: FormData): Promise<RespondState> {
  const accept = form.get("answer") !== "decline";
  if (accept && form.get("agree") !== "on") return { error: "Tick the box to agree first." };
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || h.get("x-real-ip") || null;
  try {
    const status = await withService(getDatabase(), (tx) =>
      respondToDocument(tx, token, { accept, name: String(form.get("name") ?? ""), signature: String(form.get("signature") ?? "") || null, reason: String(form.get("reason") ?? ""), ip }),
    );
    return { status };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("document response not saved", error);
    return { error: "That didn't go through. Please try again." };
  }
}

/** The client's Pay button: a payment link with the account's own Razorpay for the document's total (reused while pending). */
export async function payAction(token: string, _: RespondState): Promise<RespondState> {
  let url: string;
  try {
    const origin = await requestOrigin();
    url = await withService(getDatabase(), (tx) => startDocumentPayment(tx, token, origin));
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("document payment not started", error);
    return { error: "Payment couldn't start. Please try again." };
  }
  redirect(url);
}
