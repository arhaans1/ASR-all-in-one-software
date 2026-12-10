import { ATTACHMENT_BUCKET } from "@asr/core";
import { NextResponse } from "next/server";
import { requireRealUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Opens a conversation attachment: a one-minute signed link, only if storage rules let this person read it. */
export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const parts = (await params).path.map((p) => decodeURIComponent(p));
  if (parts.length < 3 || parts.some((p) => !p || p === "." || p === "..")) return new Response("Not found", { status: 404 });
  await requireRealUser(); // signed in, and past the sign-in code if they use one
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.storage.from(ATTACHMENT_BUCKET).createSignedUrl(parts.join("/"), 60);
  if (!data?.signedUrl) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(data.signedUrl, 302);
}
