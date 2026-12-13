import { redirect } from "next/navigation";
import { requirePortal } from "../../_ui/load";
import { portalBase, portalHome } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/** Older links: the main community is the Community tab, groups live under Groups. */
export default async function CommunityRedirect({ params, searchParams }: { params: Promise<{ subAccountId: string; communityId: string }>; searchParams: Promise<{ ch?: string }> }) {
  const { subAccountId: sub, communityId } = await params;
  const base = await portalBase(sub);
  const { space } = await requirePortal(sub, `/community/${communityId}`);
  const ch = (await searchParams).ch;
  const q = typeof ch === "string" && /^[0-9a-f-]{36}$/i.test(ch) ? `?ch=${ch}` : "";
  redirect(space.general?.id === communityId ? `${portalHome(base)}${q}` : `${base}/groups/${communityId}${q}`);
}
