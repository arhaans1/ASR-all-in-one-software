import { LibraryPage, type LibrarySearch } from "@/components/library/library-page";
import { requireMediaLibrary } from "@/lib/session";

export const metadata = { title: "Library" };

/** The Dashboard's Library tab: the same Library as the sidebar's, inside the Dashboard frame. */
export default async function LibraryTab({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<LibrarySearch> }) {
  const { subAccountId } = await params;
  const [ctx, search] = await Promise.all([requireMediaLibrary(subAccountId), searchParams]);
  return <LibraryPage ctx={ctx} base={`/s/${subAccountId}/dashboard/library`} search={search} />;
}
