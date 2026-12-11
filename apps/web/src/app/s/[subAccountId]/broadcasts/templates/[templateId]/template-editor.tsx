"use client";

import type { EmailDesign } from "@asr/core/email-design";
import { Copy, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { deleteEmailTemplateAction, duplicateEmailTemplateAction, saveEmailTemplateAction } from "@/app/email-template-actions";
import { ConfirmButton } from "@/components/confirm-button";
import { designIsEmpty, EmailDesigner } from "@/components/email-designer";
import { Button, Card, CardBody, Input, Label } from "@/components/ui";

type T = { id: string | null; name: string; subject: string; design: EmailDesign };

/** Edit a saved email template: its name, subject and design. */
export function TemplateEditor({ subAccountId, initial, canEdit }: { subAccountId: string; initial: T; canEdit: boolean }) {
  const [t, setT] = useState<T>(initial);
  const [pending, start] = useTransition();
  const router = useRouter();
  const base = `/s/${subAccountId}/broadcasts/templates`;
  const set = (patch: Partial<T>) => setT((x) => ({ ...x, ...patch }));
  const save = () =>
    start(async () => {
      const res = await saveEmailTemplateAction(subAccountId, t);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Template saved.");
      if (!t.id) router.replace(`${base}/${res.data}`);
      else router.refresh();
    });
  const remove = () =>
    start(async () => {
      if (!t.id) return;
      const res = await deleteEmailTemplateAction(subAccountId, t.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Template deleted.");
      router.push(base);
    });

  const duplicate = () =>
    start(async () => {
      if (!t.id) return;
      const changed = t.name !== initial.name || t.subject !== initial.subject || t.design !== initial.design;
      if (changed && !window.confirm("Your unsaved changes won't be in the copy. Duplicate the last saved version?")) return;
      const res = await duplicateEmailTemplateAction(subAccountId, t.id);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Template copied.");
      router.push(`${base}/${res.data}`);
    });

  return (
    <div className="space-y-6">
      <Card>
        <CardBody className="grid gap-4 md:grid-cols-2">
          <div>
            <Label htmlFor="tpl-name">Name (only your team sees this)</Label>
            <Input id="tpl-name" value={t.name} maxLength={120} disabled={!canEdit} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Monthly newsletter" />
          </div>
          <div>
            <Label htmlFor="tpl-subject" hint="optional">Subject</Label>
            <Input id="tpl-subject" value={t.subject} maxLength={300} disabled={!canEdit} onChange={(e) => set({ subject: e.target.value })} placeholder="Used when an email starts from this template" />
          </div>
        </CardBody>
      </Card>
      <fieldset disabled={!canEdit} className="min-w-0">
        <EmailDesigner value={t.design} onChange={(design) => set({ design })} subject={t.subject} ai={canEdit ? { subAccountId, onSubject: (subject) => set({ subject }) } : undefined} />
      </fieldset>
      {canEdit ? (
        <div className="flex flex-wrap justify-between gap-2">
          {t.id ? (
            <div className="flex gap-2">
              <ConfirmButton variant="ghost" size="md" title={`Delete “${t.name}”?`} description="Emails already made from this template stay as they are." confirmLabel="Delete template" onConfirm={remove} disabled={pending}>
                <Trash2 /> Delete template
              </ConfirmButton>
              <Button type="button" variant="ghost" onClick={duplicate} disabled={pending}>
                <Copy /> Duplicate
              </Button>
            </div>
          ) : (
            <span />
          )}
          <Button type="button" onClick={save} disabled={pending || !t.name.trim() || designIsEmpty(t.design)}>
            {t.id ? "Save template" : "Create template"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
