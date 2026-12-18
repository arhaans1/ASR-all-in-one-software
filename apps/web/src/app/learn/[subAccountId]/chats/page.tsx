import { redirect } from "next/navigation";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/** The old Chats tab: now Messages (docs/COMMUNITY.md "Messages"), keeping any query (old links and emails). */
export default async function Chats({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { subAccountId: sub } = await params;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v]) query.append(k, one);
  const q = query.toString();
  redirect(`${await portalBase(sub)}/messages${q ? `?${q}` : ""}`);
}
