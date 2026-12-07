"use client";

import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { setContactEnrollmentAction, setContactMemberAction } from "./access-actions";

function useAct() {
  const [pending, start] = useTransition();
  const act = (run: () => Promise<ActionState>) =>
    start(async () => {
      const r = await run();
      if (r?.error) toast.error(r.error);
      else if (r?.message) toast.success(r.message);
    });
  return { pending, act };
}

/** Remove or give back one course's access from the contact page. */
export function EnrollmentToggle({ subAccountId, contactId, enrollmentId, title, active }: { subAccountId: string; contactId: string; enrollmentId: string; title: string; active: boolean }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-label={`${active ? "Remove access to" : "Give back access to"} ${title}`}
      onClick={() => {
        if (active && !confirm(`Remove access to “${title}”? Their progress is kept if you give it back.`)) return;
        act(() => setContactEnrollmentAction(subAccountId, contactId, enrollmentId, active ? "revoked" : "active", undefined));
      }}
    >
      {active ? "Remove" : "Give back"}
    </Button>
  );
}

/** Remove from or add back to one community from the contact page. */
export function MemberToggle({ subAccountId, contactId, memberId, name, active }: { subAccountId: string; contactId: string; memberId: string; name: string; active: boolean }) {
  const { pending, act } = useAct();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      aria-label={`${active ? "Remove from" : "Add back to"} ${name}`}
      onClick={() => {
        if (active && !confirm(`Remove them from “${name}”?`)) return;
        act(() => setContactMemberAction(subAccountId, contactId, memberId, active ? "removed" : "active", undefined));
      }}
    >
      {active ? "Remove" : "Add back"}
    </Button>
  );
}
