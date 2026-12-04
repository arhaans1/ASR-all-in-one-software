"use server";

import { submitBillingDetails } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { z } from "zod";

export type BillingFormState = { error?: string; fieldErrors?: Record<string, string>; done?: boolean } | null;

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

/** The contact's billing details form: the link's signature is checked again before anything is saved. */
export async function submitBillingDetailsAction(token: string, _: BillingFormState, form: FormData): Promise<BillingFormState> {
  try {
    const ok = await withService(getDatabase(), (tx) =>
      submitBillingDetails(tx, token, {
        companyName: field(form, "companyName"),
        gstin: field(form, "gstin"),
        pan: field(form, "pan"),
        address: field(form, "address"),
        stateCode: field(form, "stateCode"),
        email: field(form, "email"),
        phone: field(form, "phone"),
      }),
    );
    return ok ? { done: true } : { error: "This link has expired. Ask for a new one." };
  } catch (error) {
    if (error instanceof z.ZodError) {
      const fieldErrors: Record<string, string> = {};
      for (const issue of error.issues) fieldErrors[String(issue.path[0] ?? "form")] ??= issue.message;
      return { error: "Please check the highlighted fields.", fieldErrors };
    }
    console.error("billing details not saved", error);
    return { error: "Your details couldn't be saved. Please try again." };
  }
}
