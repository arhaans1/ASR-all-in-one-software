"use client";

import { Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { SignaturePad } from "@/components/forms/signature-pad";
import { Button, Field } from "@/components/ui";
import { removeSignerAction } from "../actions";

/** Takes a signer off the document (before anyone has signed). */
export function RemoveSignerButton({ subAccountId, documentId, signerId, name }: { subAccountId: string; documentId: string; signerId: string; name: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={`Remove ${name}`}
      disabled={pending}
      onClick={() => {
        if (!confirm(`Remove ${name} as a signer?`)) return;
        start(async () => {
          const r = await removeSignerAction(subAccountId, documentId, signerId);
          if (r?.error) toast.error(r.error);
          else if (r?.message) toast.success(r.message);
        });
      }}
    >
      <Trash2 />
    </Button>
  );
}

/** The countersign dialog's fields: a typed name and a drawn signature. */
export function CountersignFields({ defaultName }: { defaultName: string }) {
  const [signature, setSignature] = useState("");
  return (
    <>
      <Field label="Your full name" name="name" defaultValue={defaultName} maxLength={120} required autoComplete="name" />
      <div>
        <p id="cs-sig-label" className="text-sm font-medium text-ink">
          Your signature
        </p>
        <input type="hidden" name="signature" value={signature} />
        <SignaturePad id="cs-sig" value={signature} invalid={false} describedBy="cs-sig-label" onChange={setSignature} />
      </div>
    </>
  );
}
