"use server";

import { rateReviewRequest, saveReviewTestimonial } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

/** The contact's rating and optional private feedback (signed out, through app.reputation_rate). */
export async function rateAction(token: string, form: FormData) {
  const rating = Number(form.get("rating"));
  const feedback = String(form.get("feedback") ?? "");
  if (Number.isInteger(rating) && rating >= 1 && rating <= 5) {
    await withAnon(getDatabase(), (tx) => rateReviewRequest(tx, token, rating, feedback));
  }
  // Same address: without revalidating, the client keeps the unrated page and the rating looks lost.
  const path = `/rate/${encodeURIComponent(token)}`;
  revalidatePath(path);
  redirect(path);
}

/** The contact's words for others to read, and whether the business may show them (docs/REPUTATION.md "Reviews widget"). */
export async function testimonialAction(token: string, form: FormData) {
  const text = String(form.get("testimonial") ?? "").trim();
  if (text) await withAnon(getDatabase(), (tx) => saveReviewTestimonial(tx, token, text, form.get("publicOk") === "on"));
  const path = `/rate/${encodeURIComponent(token)}`;
  revalidatePath(path);
  redirect(path);
}
