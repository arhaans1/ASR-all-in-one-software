"use client";

import { AI_AGENT_PRODUCT_KEYS, AI_AGENT_PRODUCTS, type AiAgentProduct } from "@asr/core/ai-brain-client";
import { BrandColorField } from "@/components/brand-color-field";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { Field, SelectField } from "@/components/ui";
import { archiveAgencyAction, setAgencyPlanAction, setAiAgentAgencyAction, setAiLeadCheckAgencyAction, setNotetakerAgencyAction, updateAgencyAction } from "./actions";

/**
 * The dialogs of one row in Super admin → All agencies. They're put together in the browser: the list holds every agency, and
 * sending each row's dialogs ready-made took most of the page's size.
 */
type Row = { id: string; name: string };

export function PlanDialog({ id, name, plan, plans }: Row & { plan: string; plans: { key: string; label: string }[] }) {
  return (
    <FormDialog
      trigger="Change"
      triggerVariant="ghost"
      triggerSize="sm"
      plusIcon={false}
      triggerLabel={`Change plan for ${name}`}
      title={`Change ${name}'s plan`}
      description="Limits change straight away. This doesn't touch the agency's billing: change or cancel its subscription separately."
      action={setAgencyPlanAction.bind(null, id)}
      submitLabel="Change plan"
    >
      <SelectField label="Plan" name="plan" defaultValue={plan}>
        {plans.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label}
          </option>
        ))}
      </SelectField>
    </FormDialog>
  );
}

export function NotetakerDialog({ id, name, on }: Row & { on: boolean }) {
  return (
    <ConfirmDialog
      trigger={on ? "Turn off" : "Turn on"}
      triggerLabel={`Turn the notetaker ${on ? "off" : "on"} for ${name}`}
      danger={on}
      title={`Turn the notetaker ${on ? "off" : "on"} for ${name}?`}
      description={
        on
          ? "Recordings going on now stop, and planned ones are canceled, in all its accounts. Recordings already made stay."
          : "Recording and transcribing Google Meet calls costs ASR money. The agency then picks which of its accounts can use it; all of them start off."
      }
      action={setNotetakerAgencyAction.bind(null, id, !on)}
      confirmLabel={on ? "Turn off" : "Turn on"}
    />
  );
}

export function AiCheckDialog({ id, name, on }: Row & { on: boolean }) {
  return (
    <ConfirmDialog
      trigger={on ? "Turn off" : "Turn on"}
      triggerLabel={`Turn the AI answer check ${on ? "off" : "on"} for ${name}`}
      danger={on}
      title={`Turn the AI answer check ${on ? "off" : "on"} for ${name}?`}
      description={
        on
          ? "Forms in all its subaccounts let every lead through without a check, and their booking pages open to everyone. Verdicts and training stay."
          : "The agency then picks which subaccounts can use it on their forms. It only runs on the agency's or the subaccount's own AI key, so it costs ASR nothing."
      }
      action={setAiLeadCheckAgencyAction.bind(null, id, !on)}
      confirmLabel={on ? "Turn off" : "Turn on"}
    />
  );
}

export function AgentsDialog({ id, name, on }: Row & { on: AiAgentProduct[] }) {
  return (
    <FormDialog
      trigger="Change"
      triggerVariant="ghost"
      triggerSize="sm"
      triggerLabel={`AI agents for ${name}`}
      title={`AI agents for ${name}`}
      description="The agency connects its own AI provider, which bills it directly, and picks which of its accounts can use them; all accounts start off. Turning one off stops it in all its accounts; training, keys and history stay."
      action={setAiAgentAgencyAction.bind(null, id)}
      submitLabel="Save"
    >
      {AI_AGENT_PRODUCT_KEYS.map((p) => (
        <label key={p} className="flex items-start gap-2 text-sm">
          <input type="checkbox" name={p} defaultChecked={on.includes(p)} className="mt-1" />
          <span>
            <span className="font-medium text-ink">{AI_AGENT_PRODUCTS[p].label}</span>
            <span className="block text-muted">{AI_AGENT_PRODUCTS[p].about}</span>
          </span>
        </label>
      ))}
    </FormDialog>
  );
}

export function EditDialog({ id, name, slug, logoUrl, color }: Row & { slug: string; logoUrl?: string | null; color?: string | null }) {
  return (
    <FormDialog
      trigger="Edit"
      triggerVariant="ghost"
      triggerSize="sm"
      plusIcon={false}
      title={`Edit ${name}`}
      description={`Its URL name (${slug}) stays the same.`}
      action={updateAgencyAction.bind(null, id)}
      submitLabel="Save"
    >
      <Field label="Agency name" name="name" defaultValue={name} required minLength={2} maxLength={100} />
      <Field label="Logo URL" name="logoUrl" type="url" defaultValue={logoUrl ?? ""} placeholder="https://…/logo.png" hint="optional, https://" />
      <BrandColorField defaultValue={color ?? ""} />
    </FormDialog>
  );
}

export function DeleteDialog({ id, name }: Row) {
  return (
    <ConfirmDialog
      trigger="Delete"
      triggerClassName="text-danger hover:text-danger"
      title={`Delete ${name}?`}
      description="Its people can't sign in, its client accounts are hidden, their pages and forms stop working and nothing more is sent. You can restore it here for 7 days; after that it's deleted for good with everything in it."
      action={archiveAgencyAction.bind(null, id)}
      confirmLabel="Delete agency"
      typeToConfirm={name}
    >
      <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-ink">Deleting doesn&apos;t cancel the agency&apos;s plan billing: cancel its subscription separately.</p>
    </ConfirmDialog>
  );
}
