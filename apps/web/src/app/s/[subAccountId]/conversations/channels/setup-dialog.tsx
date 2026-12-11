"use client";

import { BookOpen } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";

/** "How to set up": a channel's step-by-step guide (and its live checks) in a pop-up instead of on the page. */
export function SetupDialog({ label = "How to set up", title, description, children }: { label?: string; title: string; description: string; children: ReactNode }) {
  return (
    <Dialog
      wide
      title={title}
      description={description}
      trigger={
        <Button variant="secondary" size="sm">
          <BookOpen /> {label}
        </Button>
      }
    >
      {children}
    </Dialog>
  );
}
