"use client";

import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createStudioItemAction } from "@/app/studio-actions";
import { Button, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";

export function NewStudioItem({ subAccountId }: { subAccountId: string }) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus /> New draft
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title="New draft" description="A document to write and send for review (copy, a script, an outline…).">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              const res = await createStudioItemAction(subAccountId, title);
              if (!res.ok) return void toast.error(res.error);
              router.push(`/s/${subAccountId}/project-studio/${res.data}`);
            });
          }}
        >
          <Input aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} placeholder="e.g. Landing page copy" autoFocus />
          <div className="flex justify-end">
            <Button type="submit" disabled={busy}>
              Create
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
