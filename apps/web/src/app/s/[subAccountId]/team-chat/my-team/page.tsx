import { redirect } from "next/navigation";

/** A short address for Team Chat's My team tab, which checks who may see it (docs/COMM-HUB.md "My team"). */
export default async function MyTeamLink({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { subAccountId } = await params;
  const query = new URLSearchParams({ tab: "team" });
  for (const [key, value] of Object.entries(await searchParams)) if (key !== "tab" && typeof value === "string") query.set(key, value);
  redirect(`/s/${subAccountId}/team-chat?${query}`);
}
