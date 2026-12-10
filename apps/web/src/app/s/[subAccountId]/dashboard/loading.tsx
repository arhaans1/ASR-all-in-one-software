import { PageSkeleton } from "@/components/page-skeleton";

/** Switching the Dashboard's tabs: the header and tabs stay, the tab's content shows the spinner while it loads. */
export default function Loading() {
  return <PageSkeleton variant="cards" />;
}
