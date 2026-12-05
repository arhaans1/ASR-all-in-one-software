import { ShellSkeleton } from "@/components/page-skeleton";

// Shown while a workspace opens (its layout checks access and draws the frame).
export default function Loading() {
  return <ShellSkeleton variant="cards" />;
}
