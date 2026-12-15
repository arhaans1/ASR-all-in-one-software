"use client";

import { useTransition } from "react";
import { pickPortalAction } from "./communities/actions";

/**
 * Which community (member portal) the area shows (docs/MULTI-PORTAL.md "In the CRM"), when the account has more than
 * one: remembered per account.
 */
export function PortalSwitcher({ subAccountId, portal, portals }: { subAccountId: string; portal: { id: string; name: string }; portals: { id: string; name: string }[] }) {
  const [pending, start] = useTransition();
  return (
    <label className="inline-flex items-center gap-2 text-sm text-muted">
      <span>Community</span>
      <select
        aria-label="Community you're working on"
        className="h-9 max-w-56 rounded-lg border border-line bg-surface px-2 text-sm font-medium text-ink"
        defaultValue={portal.id}
        disabled={pending}
        onChange={(e) => {
          const id = e.currentTarget.value;
          start(() => pickPortalAction(subAccountId, id));
        }}
      >
        {portals.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
    </label>
  );
}
