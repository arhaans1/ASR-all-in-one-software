"use client";

import { Boxes, Unlink } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Label, Select } from "@/components/ui";
import { dealRecordsAction, linkRecordToAction, unlinkRecordFromAction, type LinkedRecords } from "../contacts/objects/actions";

/**
 * The deal panel's "Records": custom object records linked to the deal (docs/CONTACTS.md "Custom objects"), with link
 * and unlink. Loaded when the panel opens; hidden when the account has no records (or the person can't open Contacts).
 */
export function DealRecords({ subAccountId, dealId }: { subAccountId: string; dealId: string }) {
  const [data, setData] = useState<LinkedRecords | null>(null);
  const [pick, setPick] = useState("");
  const [pending, start] = useTransition();
  const load = useCallback(() => dealRecordsAction(subAccountId, dealId).then(setData), [subAccountId, dealId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data || (!data.records.length && !data.choices.length)) return null;

  const groups = new Map<string, LinkedRecords["choices"]>();
  for (const c of data.choices) groups.set(c.pluralName, [...(groups.get(c.pluralName) ?? []), c]);
  const run = (fn: () => Promise<{ error?: string } | undefined>, ok: string) =>
    start(async () => {
      const r = await fn();
      if (r?.error) toast.error(r.error);
      else {
        toast.success(ok);
        setPick("");
        await load();
      }
    });
  const link = () => {
    const form = new FormData();
    form.set("recordId", pick);
    form.set("targetId", dealId);
    run(() => linkRecordToAction(subAccountId, "deal", null, undefined, form), "Record linked.");
  };

  return (
    <section className="border-t border-line pt-4" aria-labelledby="deal-records" data-deal-records>
      <h3 id="deal-records" className="mb-2 text-sm font-medium text-ink">
        Records
      </h3>
      {data.records.length ? (
        <ul className="mb-3 divide-y divide-line rounded-md border border-line">
          {data.records.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
              <div className="flex min-w-0 items-center gap-2">
                <Boxes className="size-4 shrink-0 text-muted" />
                <Link href={`/s/${subAccountId}/contacts/objects/${r.objectId}/${r.id}`} className="truncate font-medium text-ink hover:text-brand hover:underline">
                  {r.name}
                </Link>
                <span className="shrink-0 text-xs text-muted">{r.objectName}</span>
              </div>
              {data.canEdit ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  aria-label={`Unlink ${r.name}`}
                  title={`Unlink ${r.name}`}
                  onClick={() => run(() => unlinkRecordFromAction(subAccountId, r.id, "deal", dealId), "Removed.")}
                >
                  <Unlink />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-3 text-sm text-muted">No records linked to this deal.</p>
      )}
      {data.choices.length ? (
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Label htmlFor={`deal-record-${dealId}`}>Link a record</Label>
            <Select id={`deal-record-${dealId}`} value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Pick a record</option>
              {[...groups].map(([group, list]) => (
                <optgroup key={group} label={group}>
                  {list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </div>
          <Button type="button" variant="secondary" disabled={!pick || pending} onClick={link}>
            Link
          </Button>
        </div>
      ) : null}
    </section>
  );
}
