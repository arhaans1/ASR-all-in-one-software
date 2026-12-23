"use server";

import { respondAsSigner, respondToDocument, startDocumentCheckout, UserFacingError } from "@asr/core";
import type { LineChoice } from "@asr/core/document-math";
import { getDatabase, withService } from "@asr/db";
import { headers } from "next/headers";
import type { StartedPayment } from "@/lib/checkout-popup";
import { startedPayment } from "@/lib/started-payment";
import { requestOrigin } from "@/lib/actions";

export type RespondState = { error?: string; status?: string } | null;

/** The client accepts (signs) or declines; the link's signature is checked again before anything changes. */
export async function respondAction(token: string, _: RespondState, form: FormData): Promise<RespondState> {
  const accept = form.get("answer") !== "decline";
  if (accept && form.get("agree") !== "on") return { error: "Tick the box to agree first." };
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || h.get("x-real-ip") || null;
  // The client's ticks and quantities ([{selected, qty}] per line); the database checks them against the lines.
  let choices: LineChoice[] | null = null;
  const raw = String(form.get("choices") ?? "");
  if (accept && raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length <= 100) {
        choices = parsed.map((c) => {
          const o = c && typeof c === "object" ? (c as Record<string, unknown>) : {};
          return { ...(typeof o.selected === "boolean" ? { selected: o.selected } : {}), ...(typeof o.qty === "number" ? { qty: o.qty } : {}) };
        });
      }
    } catch {
      return { error: "Your choices couldn't be read. Reload the page and try again." };
    }
  }
  try {
    const status = await withService(getDatabase(), (tx) =>
      respondToDocument(tx, token, { accept, name: String(form.get("name") ?? ""), signature: String(form.get("signature") ?? "") || null, reason: String(form.get("reason") ?? ""), ip, choices, values: fieldValues(form) }),
    );
    return { status };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("document response not saved", error);
    return { error: "That didn't go through. Please try again." };
  }
}

/** Another signer signs or declines on their own link (its signature is checked again before anything changes). */
export async function signerRespondAction(token: string, _: RespondState, form: FormData): Promise<RespondState> {
  const accept = form.get("answer") !== "decline";
  if (accept && form.get("agree") !== "on") return { error: "Tick the box to agree first." };
  const h = await headers();
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || h.get("x-real-ip") || null;
  try {
    const status = await withService(getDatabase(), (tx) =>
      respondAsSigner(tx, token, { accept, name: String(form.get("name") ?? ""), signature: String(form.get("signature") ?? "") || null, reason: String(form.get("reason") ?? ""), ip }),
    );
    return { status };
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    console.error("signer response not saved", error);
    return { error: "That didn't go through. Please try again." };
  }
}

/**
 * The client's Pay button: a payment with the account's own gateway for the document's total (reused while pending), in
 * the gateway's window on this page where it can (docs/PAYMENTS.md "Checkout pop-ups").
 */
export async function payAction(token: string): Promise<{ ok: true; started: StartedPayment } | { ok: false; error: string }> {
  try {
    const origin = await requestOrigin();
    const r = await withService(getDatabase(), (tx) => startDocumentCheckout(tx, token, origin, { popup: true }));
    return { ok: true, started: startedPayment(r, origin) };
  } catch (error) {
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    console.error("document payment not started", error);
    return { ok: false, error: "Payment couldn't start. Please try again." };
  }
}

/** The client's answers to the document's fields (`field.<id>`; a ticked box sends "true"). */
function fieldValues(form: FormData): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const [key, value] of form.entries()) {
    if (!key.startsWith("field.") || typeof value !== "string") continue;
    const id = key.slice(6);
    if (/^[a-z0-9]{1,12}$/.test(id)) values[id] = value;
  }
  return values;
}
