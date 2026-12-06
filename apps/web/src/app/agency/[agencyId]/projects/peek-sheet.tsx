"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/overlay";

/** The project side panel: open while `?open=` is in the address; closing it goes back to the list. */
export function PeekSheet({ title, description, closeHref, children }: { title: string; description?: string; closeHref: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Sheet open title={title} description={description} wide onOpenChange={(o) => !o && router.push(closeHref, { scroll: false })}>
      {children}
    </Sheet>
  );
}
