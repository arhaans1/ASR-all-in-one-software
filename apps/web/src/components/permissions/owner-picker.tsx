"use client";

import { UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setContactOwnerAction } from "@/app/permission-actions";
import { Avatar, Label, Select } from "../ui";
import { cn } from "../ui/cn";

/** Who owns a contact. Team members limited to "assigned records" see the contacts they own. */
export function OwnerPicker({
  subAccountId,
  contactId,
  ownerUserId,
  people,
  disabled,
  inline = false,
}: {
  subAccountId: string;
  contactId: string;
  ownerUserId: string | null;
  people: { userId: string; name: string }[];
  disabled?: boolean;
  /** The contact page header: "Owner" then the person's avatar and name in one compact pill. */
  inline?: boolean;
}) {
  const [value, setValue] = useState(ownerUserId ?? "");
  const [busy, start] = useTransition();
  const router = useRouter();
  const owner = people.find((p) => p.userId === value);
  return (
    <div className={cn(inline ? "flex items-center gap-2" : "mb-4")}>
      {inline ? (
        <label htmlFor="contact-owner" className="text-xs text-muted">
          Owner
        </label>
      ) : (
        <Label htmlFor="contact-owner">Owner</Label>
      )}
      <div className={cn(inline && "relative flex items-center")}>
        {inline ? (
          <span className="pointer-events-none absolute left-1.5 z-10">
            {owner ? (
              <Avatar name={owner.name} size="sm" />
            ) : (
              <span aria-hidden className="grid size-6 place-items-center rounded-full border border-dashed border-line-strong text-subtle">
                <UserRound className="size-3.5" />
              </span>
            )}
          </span>
        ) : null}
      <Select
        id="contact-owner"
        value={value}
        disabled={disabled || busy}
        className={cn(inline && "h-8 w-auto max-w-44 rounded-full py-0 pl-9 text-sm")}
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
    </div>
  );
}
