"use client";

import { PenLine } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { renameFunnelAction } from "./actions";

/** "Rename" for a funnel: the Funnels list's row menu and the funnel page's header. */
export function RenameFunnelDialog({ subAccountId, funnel, onClose }: { subAccountId: string; funnel: { id: string; name: string } | null; onClose: () => void }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <Dialog open={!!funnel} onOpenChange={(o) => !o && onClose()} title="Rename funnel" description="Its pages, forms and automations keep their names.">
      {funnel ? (
        <form
          key={funnel.id}
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "");
            start(async () => {
              const res = await renameFunnelAction(subAccountId, funnel.id, name);
              if (!res.ok) return void toast.error(res.error ?? "Something went wrong.");
              toast.success(`Renamed to "${res.data.name}".`);
              onClose();
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="rename-funnel-name">Funnel name</Label>
            <Input id="rename-funnel-name" name="name" defaultValue={funnel.name} maxLength={80} required autoFocus />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save
            </Button>
          </div>
        </form>
      ) : null}
    </Dialog>
  );
}

/** The funnel page's header button. */
export function RenameFunnelButton({ subAccountId, funnel }: { subAccountId: string; funnel: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <PenLine /> Rename
      </Button>
      <RenameFunnelDialog subAccountId={subAccountId} funnel={open ? funnel : null} onClose={() => setOpen(false)} />
    </>
  );
}
