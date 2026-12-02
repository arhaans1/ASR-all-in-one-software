"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setContactOwnerAction } from "@/app/permission-actions";
import { Label, Select } from "../ui";

/** Who owns a contact. Team members limited to "assigned records" see the contacts they own. */
export function OwnerPicker({ subAccountId, contactId, ownerUserId, people, disabled }: { subAccountId: string; contactId: string; ownerUserId: string | null; people: { userId: string; name: string }[]; disabled?: boolean }) {
  const [value, setValue] = useState(ownerUserId ?? "");
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <div className="mb-4">
      <Label htmlFor="contact-owner">Owner</Label>
      <Select
        id="contact-owner"
        value={value}
        disabled={disabled || busy}
        onChange={(e) => {
          const next = e.target.value;
          const prev = value;
          setValue(next);
          start(async () => {
            const res = await setContactOwnerAction(subAccountId, contactId, next || null);
            if (!res.ok) {
              setValue(prev);
              return void toast.error(res.error);
            }
            toast.success("Owner updated.");
            router.refresh();
          });
        }}
      >
        <option value="">No owner</option>
        {people.map((p) => (
          <option key={p.userId} value={p.userId}>
            {p.name}
          </option>
        ))}
      </Select>
    </div>
  );
}
