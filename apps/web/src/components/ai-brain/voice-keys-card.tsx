"use client";

import { VOICE_PROVIDER_KEYS, VOICE_PROVIDERS, type VoiceKeyInfo } from "@asr/core/ai-brain-client";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field, SelectField } from "@/components/ui";
import { removeVoiceKeyAction, saveVoiceKeyAction, useVoiceKeyAction as putInUseAction } from "./actions";

/** Voice AI accounts: the provider bills whoever owns the key. One is in use at a time. */
export function VoiceKeysCard({ owner, keys }: { owner: { agencyId: string; subAccountId: string | null }; keys: VoiceKeyInfo[] }) {
  return (
    <Card id="voice">
      <CardHeader
        title="Voice provider"
        description={
          owner.subAccountId
            ? "Calls use your agency's voice AI unless you connect your own here. The provider bills whoever owns the key. Keys are encrypted and never shown again."
            : "Connect your own voice AI account. The provider bills you directly for the minutes; we don't charge for them. Keys are encrypted and never shown again."
        }
      />
      <CardBody className="grid gap-4 xl:grid-cols-3">
        {VOICE_PROVIDER_KEYS.map((p) => {
          const info = VOICE_PROVIDERS[p];
          const saved = keys.find((k) => k.provider === p);
          return (
            <section key={p} className="space-y-4 rounded-lg border border-line p-4" aria-label={info.label} data-voice-provider={p}>
              <div>
                <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
                  {info.label} {saved ? <Badge tone={saved.inUse ? "success" : "neutral"}>{saved.inUse ? "In use" : "Connected"}</Badge> : null}
                </h3>
                <p className="mt-1 text-xs text-muted">{info.about}</p>
                <p className="mt-1 text-xs text-muted">
                  {saved ? (
                    `Key ending …${saved.keyHint}`
                  ) : (
                    <>
                      Get a key at{" "}
                      <a href={info.keyUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                        {new URL(info.keyUrl).host}
                      </a>
                    </>
                  )}
                </p>
              </div>
              <ActionForm action={saveVoiceKeyAction.bind(null, owner)} className="space-y-3" key={saved?.keyHint ?? "new"}>
                <input type="hidden" name="provider" value={p} />
                <SelectField id={`${p}-voice-model`} label="Model" aria-label={`${info.label} model`} name="model" defaultValue={saved?.model || info.models[0]!.id}>
                  {info.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {saved?.model && !info.models.some((m) => m.id === saved.model) ? <option value={saved.model}>{saved.model}</option> : null}
                </SelectField>
                {info.voices.length ? (
                  <SelectField id={`${p}-voice-voice`} label="Voice" aria-label={`${info.label} voice`} name="voice" defaultValue={saved?.voice || info.defaultVoice}>
                    {info.voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </SelectField>
                ) : (
                  <Field id={`${p}-voice-voice`} label="Voice ID" aria-label={`${info.label} voice ID`} name="voice" defaultValue={saved?.voice} required placeholder="Copy it from your voice library there" />
                )}
                <Field
                  id={`${p}-voice-key`}
                  label={saved ? "Replace key" : "API key"}
                  aria-label={`${info.label} ${saved ? "replacement key" : "API key"}`}
                  hint={saved ? "leave blank to keep it" : undefined}
                  name="apiKey"
                  type="password"
                  autoComplete="off"
                  required={!saved}
                  placeholder={info.keyHint}
                />
                <SubmitButton size="sm" aria-label={`Save ${info.label}`}>
                  Save
                </SubmitButton>
              </ActionForm>
              {saved ? (
                <div className="flex flex-wrap gap-2">
                  {saved.inUse ? null : (
                    <ActionForm action={putInUseAction.bind(null, owner, p)} successMessage={`Calls now use ${info.label}.`}>
                      <SubmitButton size="sm" variant="secondary" aria-label={`Use ${info.label} for calls`}>
                        Use for calls
                      </SubmitButton>
                    </ActionForm>
                  )}
                  <ActionForm action={removeVoiceKeyAction.bind(null, owner, p)} successMessage={`${info.label} removed.`}>
                    <SubmitButton size="sm" variant="ghost" className="text-danger" aria-label={`Remove ${info.label} key`} confirm={`Remove the ${info.label} key? Calls that use it stop working.`}>
                      Remove key
                    </SubmitButton>
                  </ActionForm>
                </div>
              ) : null}
              <p className="rounded-lg bg-surface-muted p-2 text-xs text-muted" data-voice-terms={p}>
                {info.disclosure}{" "}
                <a href={info.termsUrl} target="_blank" rel="noreferrer" className="text-brand hover:underline">
                  Their terms
                </a>
                . Use “Call notice” for this.
              </p>
            </section>
          );
        })}
      </CardBody>
    </Card>
  );
}
