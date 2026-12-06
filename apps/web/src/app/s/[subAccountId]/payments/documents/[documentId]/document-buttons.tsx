"use client";

import { KIND_LABEL, type DocumentKind } from "@asr/core/document-math";
import { ArrowRight, Ban, RefreshCw, Trash2, Undo2 } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { clearPaymentAction, convertDocumentAction, removePaymentAction, deleteDocumentAction, refreshClientAction, voidDocumentAction } from "../actions";

function useAct() {
  const [pending, start] = useTransition();
  const act = (run: () => Promise<ActionState>) =>
    start(async () => {
      const r = await run();
      if (r?.error) toast.error(r.error);
      else if (r?.message) toast.success(r.message);
    });
  return { pending, act };
}

type Props = { subAccountId: string; documentId: string };

/** "Convert to estimate / contract / invoice": a new draft with the same client and lines. */
export function ConvertButton({ subAccountId, documentId, to }: Props & { to: DocumentKind }) {
  const { pending, act } = useAct();
  return (
    <Button variant="secondary" size="sm" disabled={pending} onClick={() => act(() => convertDocumentAction(subAccountId, documentId, to))}>
      <ArrowRight /> {pending ? "Making…" : `Make ${KIND_LABEL[to].toLowerCase()}`}
    </Button>
  );
}

export function RefreshClientButton(p: Props) {
  const { pending, act } = useAct();
  return (
    <Button variant="ghost" size="sm" disabled={pending} onClick={() => act(() => refreshClientAction(p.subAccountId, p.documentId))}>
      <RefreshCw /> Update client from contact
    </Button>
  );
}

export function ClearPaymentButton(p: Props) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (confirm("Remove the recorded payment?")) act(() => clearPaymentAction(p.subAccountId, p.documentId));
      }}
    >
      <Undo2 /> Remove payment
    </Button>
  );
}

export function VoidButton({ number, ...p }: Props & { number: string }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (confirm(`Void ${number}? The client will see it was cancelled, and the number stays used.`)) act(() => voidDocumentAction(p.subAccountId, p.documentId));
      }}
    >
      <Ban /> Void
    </Button>
  );
}

export function DeleteButton({ number, ...p }: Props & { number: string }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() => {
        if (confirm(`Delete the draft ${number}?`)) act(() => deleteDocumentAction(p.subAccountId, p.documentId));
      }}
    >
      <Trash2 /> Delete
    </Button>
  );
}

/** Removes one payment recorded on an invoice (a mistake). */
export function RemovePaymentButton({ subAccountId, documentId, paymentId, label }: Props & { paymentId: string; label: string }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-label={`Remove the payment of ${label}`}
      onClick={() => {
        if (confirm(`Remove the payment of ${label}?`)) act(() => removePaymentAction(subAccountId, documentId, paymentId));
      }}
    >
      <Trash2 />
    </Button>
  );
}
