"use server";

import { authorizeInput, clientForAuthorize, createAuthorizationCode, redirectWith } from "@asr/core";
import { redirect } from "next/navigation";
import { requestOrigin } from "@/lib/actions";
import { asUser } from "@/lib/session";

/** Allow or deny an AI app's request. The request is checked again here (never trust the form). */
export async function decideAction(form: FormData) {
  const raw = Object.fromEntries([...form.entries()].filter(([k, v]) => k !== "decision" && typeof v === "string" && v !== ""));
  const req = authorizeInput.parse(raw);
  const client = await asUser((tx) => clientForAuthorize(tx, req));
  if (!client) throw new Error("Unknown app or redirect address");
  const iss = await requestOrigin();
  if (form.get("decision") !== "allow") redirect(redirectWith(req.redirect_uri, { error: "access_denied", state: req.state, iss }));
  const code = await asUser((tx) => createAuthorizationCode(tx, req));
  redirect(redirectWith(req.redirect_uri, { code, state: req.state, iss }));
}
