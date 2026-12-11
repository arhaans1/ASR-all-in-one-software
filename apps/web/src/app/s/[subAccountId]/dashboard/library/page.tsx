import { redirect } from "next/navigation";

/** The Library is one page now, /media (the sidebar's Library); old Dashboard tab links keep their folder or search. */
export default async function LibraryTab({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ subAccountId }, sp] = await Promise.all([params, searchParams]);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (typeof v === "string") qs.set(k, v);
  redirect(`/s/${subAccountId}/media${qs.size ? `?${qs}` : ""}`);
}
