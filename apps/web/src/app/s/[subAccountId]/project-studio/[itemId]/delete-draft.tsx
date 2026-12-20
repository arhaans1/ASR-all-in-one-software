"use client";

import { Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { deleteStudioItemAction } from "@/app/studio-actions";
import { ConfirmButton } from "@/components/confirm-button";

/** Deletes the draft (people who can edit Project Studio); any review links stop working. */
export function DeleteDraft({ subAccountId, itemId, title, reviewed }: { subAccountId: string; itemId: string; title: string; reviewed: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <ConfirmButton
      variant="secondary"
      disabled={pending}
      title={`Delete “${title}”?`}
      description={reviewed ? "The draft, its versions and its review links go for good: anyone with a review link can't open it any more." : "The draft and its versions go for good."}
      confirmLabel="Delete draft"
      onConfirm={() =>
        start(async () => {
          const r = await deleteStudioItemAction(subAccountId, itemId);
          if (!r.ok) return void toast.error(r.error);
          toast.success("Draft deleted.");
          router.push(`/s/${subAccountId}/project-studio`);
        })
      }
    >
      <Trash2 className="size-4" aria-hidden /> Delete
    </ConfirmButton>
  );
}
