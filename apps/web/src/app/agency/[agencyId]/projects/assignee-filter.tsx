"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Select } from "@/components/ui";

/** "Tasks for": shows only projects where that person has open tasks (keeps the other filters). */
export function AssigneeFilter({ team, value }: { team: { userId: string; name: string | null; email: string | null }[]; value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <Select
      aria-label="Tasks assigned to"
      value={value}
      onChange={(e) => {
        const next = new URLSearchParams(params.toString());
        if (e.target.value) next.set("assignee", e.target.value);
        else next.delete("assignee");
        router.push(`${pathname}?${next.toString()}`);
      }}
      className="h-8 w-44 py-1 text-sm"
    >
      <option value="">Tasks for anyone</option>
      {team.map((m) => <option key={m.userId} value={m.userId}>Tasks for {m.name || m.email || "team member"}</option>)}
    </Select>
  );
}
