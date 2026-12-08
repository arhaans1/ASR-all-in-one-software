"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { toast } from "sonner";
import { Select } from "@/components/ui";

/** The project's status (Onboarding … Ready to launch … Launched): saved as soon as it's picked. */
export function StatusSelect({ value, statuses, onChange }: { value: string; statuses: { value: string; label: string }[]; onChange: (status: string) => Promise<{ ok: true; data: unknown } | { ok?: false; error: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [shown, setShown] = useOptimistic(value);
  return (
    <Select
      aria-label="Project status"
      className="h-9 w-44"
      value={shown}
      disabled={pending}
      onChange={(e) => {
        const next = e.target.value;
        start(async () => {
          setShown(next);
          const res = await onChange(next);
          if (!res.ok) toast.error(res.error);
          else toast.success(`Status: ${statuses.find((s) => s.value === next)?.label ?? next}`);
          router.refresh();
        });
      }}
    >
      {statuses.map((s) => (
        <option key={s.value} value={s.value}>
          {s.label}
        </option>
      ))}
    </Select>
  );
}
