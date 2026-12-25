"use client";

import { Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { SignaturePad } from "@/components/forms/signature-pad";
import { Button, Checkbox, Field } from "@/components/ui";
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

/** The countersign dialog's fields: a typed name, and the saved signature (Document settings) or a drawn one. */
export function CountersignFields({ defaultName, savedSignature, savedStamp }: { defaultName: string; savedSignature?: string | null; savedStamp?: string | null }) {
  const [signature, setSignature] = useState("");
  const [saved, setSaved] = useState(Boolean(savedSignature));
  return (
    <>
      <Field label="Your full name" name="name" defaultValue={defaultName} maxLength={120} required autoComplete="name" />
      {savedSignature ? <Checkbox name="useSaved" label={savedStamp ? "Use the saved signature and stamp" : "Use the saved signature"} checked={saved} onChange={(e) => setSaved(e.target.checked)} /> : null}
      {saved && savedSignature ? (
        <div className="flex items-end gap-4 rounded-lg border border-line bg-white p-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- the account's own image, at its stored address */}
          <img src={savedSignature} alt="Saved signature" className="max-h-20 max-w-48 object-contain" />
          {/* eslint-disable-next-line @next/next/no-img-element -- the account's own image, at its stored address */}
          {savedStamp ? <img src={savedStamp} alt="Company stamp" className="max-h-20 max-w-20 object-contain" /> : null}
        </div>
      ) : (
      <div>
        <p id="cs-sig-label" className="text-sm font-medium text-ink">
          Your signature
        </p>
        <input type="hidden" name="signature" value={signature} />
        <SignaturePad id="cs-sig" value={signature} invalid={false} describedBy="cs-sig-label" onChange={setSignature} />
      </div>
      )}
    </>
  );
}
