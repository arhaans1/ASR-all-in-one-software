"use client";

import type { PlanOptions } from "@asr/core";
import { Link2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import type { DataResult } from "@/lib/actions";
import { CopyLink } from "./copy-link";
import { buttonClass } from "./ui/button";

/**
 * Paying for an existing client account (docs/HIERARCHY.md "Paying for an existing account"): pick one of the agency's
 * client plan products and get its checkout link tied to this account (signed on the server). The agency copies it and
 * sends it; the account's own people open it straight away.
 */
export function PlanPaymentLinkPicker({
  accountName,
  load,
  makeLink,
  initial,
  open = false,
}: {
  accountName: string;
  /** Loads the account's plan and the plan products (the agency's card menu loads them when the dialog opens). */
  load?: () => Promise<DataResult<PlanOptions>>;
  makeLink: (productId: string) => Promise<DataResult<string>>;
  initial?: PlanOptions;
  /** The account's own page: open the checkout instead of showing a link to copy. */
  open?: boolean;
}) {
  const [options, setOptions] = useState<PlanOptions | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    if (initial || !load) return;
    let live = true;
    void load().then((r) => {
      if (!live) return;
      if (r.ok) setOptions(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [initial, load]);

  const pick = (productId: string) =>
    startTransition(async () => {
      setError(null);
      const r = await makeLink(productId);
      if (!r.ok) return setError(r.error);
      if (open) window.location.href = r.data;
      else setLinks((l) => ({ ...l, [productId]: r.data }));
    });

  if (error && !options) return <p className="text-sm text-danger">{error}</p>;
  if (!options) return <p className="text-sm text-muted">Loading plans…</p>;
  return (
    <div className="space-y-3 text-sm" data-plan-options>
      <p className="text-muted">
        {options.planName ? (
          <>
            {accountName} is on <strong className="text-ink">{options.planName}</strong>.
          </>
        ) : (
          <>{accountName} has no plan yet.</>
        )}
        {options.subscription ? ` Paid by the ${options.subscription.productName} subscription (${options.subscription.price}).` : ""}
      </p>
      {options.subscription ? (
        <p className="rounded-lg bg-warning/10 px-3 py-2 text-ink">
          This account already has a plan subscription, so a second one can&apos;t be started. To move it to another plan, change or cancel that subscription in Payments first.
        </p>
      ) : options.products.length === 0 ? (
        <p className="rounded-lg bg-surface-muted px-3 py-2 text-muted">There are no client plans on sale yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {options.products.map((p) => (
            <li key={p.productId} className="px-3 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{p.name}</p>
                  <p className="text-xs text-muted">
                    {p.planName} · {p.price}
                  </p>
                </div>
                <button type="button" className={buttonClass(open ? "primary" : "secondary", "sm")} disabled={busy} onClick={() => pick(p.productId)}>
                  {open ? (options.planName === p.planName ? "Pay for plan" : options.planName ? "Change plan" : "Pay for plan") : <><Link2 /> Get link</>}
                </button>
              </div>
              {links[p.productId] ? <CopyLink url={links[p.productId]!} label={`Payment link for ${p.name}`} note={`Paying this link puts ${accountName} on ${p.planName}. It works for 30 days; no new account is created.`} /> : null}
            </li>
          ))}
        </ul>
      )}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}
