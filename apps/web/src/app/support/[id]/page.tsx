import { supportThreadPath } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { asUser, requireUser } from "@/lib/session";

/**
 * The link in support emails (docs/SUPPORT.md): opens the ticket where the signed-in person reads it: the support
 * inbox for staff, else the client account's or the agency's Help › Support tickets.
 */
export default async function SupportLinkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  await requireUser();
  const target = await asUser((tx) => supportThreadPath(tx, id));
  if (!target) notFound();
  redirect(target);
}
