"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Select } from "@/components/ui";
import type { DataResult } from "@/lib/actions";

export type GaPropertyGroup = {
  source: "agency" | "client";
  label: string;
  properties: { propertyId: string; propertyName: string; accountName: string }[];
};

/**
 * Pick a GA4 property (docs/GOOGLE_ANALYTICS.md): the properties are loaded when the button is pressed (a Google round
 * trip), grouped by the Google account that sees them, then linked with `link`. Used on Reporting → Google Analytics and
 * on the agency's Google Analytics page.
 */
export function GaPropertyPicker({
  load,
  link,
  current,
  label = "Choose GA4 property",
  variant = "primary",
}: {
  load: () => Promise<DataResult<GaPropertyGroup[]>>;
  link: (input: { propertyId: string; source: "agency" | "client" }) => Promise<DataResult<null>>;
  current?: string | null;
  label?: string;
  variant?: "primary" | "secondary";
}) {
  const router = useRouter();
  const [groups, setGroups] = useState<GaPropertyGroup[] | null>(null);
  const [choice, setChoice] = useState("");
  const [loading, startLoading] = useTransition();
  const [saving, startSaving] = useTransition();
  const open = () =>
    startLoading(async () => {
      const r = await load();
      if (!r.ok) return void toast.error(r.error);
      setGroups(r.data);
      const first = r.data.flatMap((g) => g.properties.map((p) => `${g.source}:${p.propertyId}`)).find((v) => v.endsWith(`:${current}`));
      setChoice(first ?? "");
    });
  const save = () =>
    startSaving(async () => {
      const [source, propertyId] = choice.split(":") as ["agency" | "client", string];
      const r = await link({ propertyId, source });
      if (!r.ok) return void toast.error(r.error);
      toast.success("GA4 property linked. The numbers fill in over the next few minutes.");
      setGroups(null);
      router.refresh();
    });
  if (!groups)
    return (
      <Button type="button" variant={variant} size="sm" onClick={open} disabled={loading} data-ga-choose="">
        {loading ? "Loading properties…" : label}
      </Button>
    );
  const none = groups.every((g) => !g.properties.length);
  return (
    <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center" data-ga-picker="">
      {none ? (
        <p className="text-sm text-muted">
          This Google account can&apos;t see any GA4 property yet.{" "}
          <a href="https://analytics.google.com/" target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
            Create a free one in Google Analytics
          </a>
          , or ask its owner to give this account Viewer access.
        </p>
      ) : (
        <Select aria-label="GA4 property" value={choice} onChange={(e) => setChoice(e.target.value)} className="min-w-0 sm:max-w-md">
          <option value="">Pick a property…</option>
          {groups.map((g) => (
            <optgroup key={g.source} label={g.label}>
              {g.properties.map((p) => (
                <option key={`${g.source}:${p.propertyId}`} value={`${g.source}:${p.propertyId}`}>
                  {p.accountName ? `${p.accountName} › ` : ""}
                  {p.propertyName} ({p.propertyId})
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      )}
      <div className="flex gap-2">
        {none ? null : (
          <Button type="button" size="sm" onClick={save} disabled={!choice || saving}>
            {saving ? "Linking…" : "Link property"}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={() => setGroups(null)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** A small button that runs an action (unlink, disconnect) after asking, then refreshes the page. */
export function GaActionButton({ run, children, confirm, done }: { run: () => Promise<DataResult<null>>; children: string; confirm?: string; done?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      disabled={pending}
      onClick={() => {
        if (confirm && !window.confirm(confirm)) return;
        start(async () => {
          const r = await run();
          if (!r.ok) return void toast.error(r.error);
          if (done) toast.success(done);
          router.refresh();
        });
      }}
    >
      {children}
    </Button>
  );
}
