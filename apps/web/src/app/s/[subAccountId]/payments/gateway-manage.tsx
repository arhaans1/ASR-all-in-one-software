"use client";

import { useState, type ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyLink } from "@/components/copy-link";
import { buttonClass } from "@/components/ui/button";
import { Dialog } from "@/components/ui/overlay";
import type { ActionState } from "@/lib/actions";

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/**
 * A connected gateway's Manage dialog on Payments → Connect Gateway: its webhook URL and events, new keys (the same
 * fields as Connect, `children`) and Disconnect. Everything here is also on the MCP tools
 * (`connect_payment_gateway`, `get_payment_gateway_status`, `disconnect_payment_gateway`).
 */
export function GatewayManage({
  name,
  keyHint,
  testMode,
  help,
  webhookUrl,
  events,
  popup,
  missingSecret,
  replace,
  disconnect,
  children,
}: {
  name: string;
  keyHint: string;
  testMode: boolean;
  help: string;
  webhookUrl: string;
  events: string;
  popup: { how: string; steps: string[] };
  missingSecret: boolean;
  replace: Action;
  disconnect: Action;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setEditing(false);
      }}
      wide
      title={`Manage ${name}`}
      description={`Connected · ${testMode ? "Test mode" : "Live"} · key ending ${keyHint}`}
      trigger={
        <button type="button" aria-label={`Manage ${name}`} className={buttonClass("secondary", "md", "w-full")}>
          Manage
        </button>
      }
    >
      <div className="space-y-5 text-sm" data-gateway-manage>
        <section>
          <h3 className="font-medium text-ink">Webhook URL</h3>
          <p className="mt-0.5 text-muted">Add it in your {name} dashboard so payments confirm even if the buyer closes the tab.</p>
          <CopyLink url={webhookUrl} label={`${name} webhook URL`} />
          <p className="mt-2 text-xs text-muted">{events}</p>
          {missingSecret ? (
            <p className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-xs text-ink" data-webhook-secret-missing>
              {name === "PayPal" ? "No webhook saved: subscriptions and instalments can't be sold until it's added. Save your keys again under Replace keys, or paste the webhook ID there." : "No webhook secret saved: subscriptions and instalments can't be sold until you add one under Replace keys."}
            </p>
          ) : null}
        </section>

        <section className="border-t border-line pt-5" data-gateway-popup>
          <h3 className="font-medium text-ink">Payment window on your page</h3>
          <p className="mt-0.5 text-muted">{popup.how}</p>
          {popup.steps.length ? (
            <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-ink">
              {popup.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          ) : (
            <p className="mt-2 text-xs text-muted">Nothing to change in {name}.</p>
          )}
          <p className="mt-2 text-xs text-muted">If the window can&apos;t open on a buyer&apos;s phone, they go to {name}&apos;s own payment page instead.</p>
        </section>

        <section className="border-t border-line pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="font-medium text-ink">Keys</h3>
              <p className="mt-0.5 text-muted">{help}</p>
            </div>
            {editing ? null : (
              <button type="button" className={buttonClass("secondary", "sm")} onClick={() => setEditing(true)}>
                Replace keys
              </button>
            )}
          </div>
          {editing ? (
            <ActionForm action={replace} className="mt-4 space-y-4" onSuccess={() => setEditing(false)}>
              {children}
              <div className="flex justify-end gap-2">
                <button type="button" className={buttonClass("secondary")} onClick={() => setEditing(false)}>
                  Cancel
                </button>
                <SubmitButton>Check and save</SubmitButton>
              </div>
            </ActionForm>
          ) : null}
        </section>

        <section className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
          <p className="min-w-0 flex-1 text-xs text-muted">Disconnecting stops new checkouts through {name}. Past orders stay in Transactions.</p>
          <ConfirmDialog
            trigger="Disconnect"
            triggerClassName="text-danger"
            title={`Disconnect ${name}?`}
            description={`Products that collect with ${name} can't be bought until you connect it again.`}
            confirmLabel="Disconnect"
            action={disconnect}
            onSuccess={() => setOpen(false)}
          />
        </section>
      </div>
    </Dialog>
  );
}
