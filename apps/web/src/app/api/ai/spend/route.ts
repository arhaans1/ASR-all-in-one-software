import { getSpend } from "@asr/core";
import { asUser, requireAgency } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Month-to-date AI spend (JSON) for an agency or one of its client accounts; row-level security limits what each person sees. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const agencyId = url.searchParams.get("agency") ?? "";
  const sub = url.searchParams.get("sub") ?? undefined;
  if (!/^[0-9a-f-]{36}$/i.test(agencyId) || (sub && !/^[0-9a-f-]{36}$/i.test(sub))) return Response.json({ error: "agency (and optional sub) ids are required" }, { status: 400 });
  await requireAgency(agencyId);
  return Response.json(await asUser((tx) => getSpend(tx, { agencyId, subAccountId: sub }, url.searchParams.get("month") ?? undefined)));
}
