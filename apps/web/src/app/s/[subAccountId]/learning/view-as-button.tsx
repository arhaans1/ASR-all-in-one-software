"use client";

import { Eye, Search, UserPlus } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { Button, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { viewAsAction, viewAsSearchAction, type ViewAsMatch } from "./view-as-actions";

/**
 * "View as" (docs/COURSES.md "Preview as member"; the Circle and Mighty Networks pattern): find a member and open the
 * portal as them, or as a new member who has nothing yet. Read only, with the preview bar and Exit, as from a member row.
 */
export function ViewAsButton({ subAccountId }: { subAccountId: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<ViewAsMatch[] | null>(null);
  const [searching, startSearch] = useTransition();

  useEffect(() => {
    const query = q.trim();
    if (query.length < 2) {
      setFound(null);
      return;
    }
    const t = setTimeout(() => startSearch(async () => setFound(await viewAsSearchAction(subAccountId, query))), 250);
    return () => clearTimeout(t);
  }, [q, subAccountId]);

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="View as"
      description="See the member portal as one of your members, or as someone who just signed up. Read only: nothing you do there is saved or sent."
      trigger={
        <Button type="button" variant="secondary" data-testid="view-as">
          <Eye aria-hidden /> View as
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search members by name or email" aria-label="Search members" className="pl-8" autoFocus />
        </div>
        {found ? (
          found.length ? (
            <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Matching members">
              {found.map((m) => (
                <li key={m.contactId} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-ink">
                      {m.name}
                      {m.team ? <span className="ml-1.5 text-xs text-muted">· Team</span> : null}
                    </p>
                    {m.email ? <p className="truncate text-xs text-muted">{m.email}</p> : null}
                  </div>
                  <form action={viewAsAction.bind(null, subAccountId, m.contactId)}>
                    <Button type="submit" size="sm" variant="ghost" aria-label={`View as ${m.name}`}>View</Button>
                  </form>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">{searching ? "Searching…" : "No members match. Members are people with a course or a group."}</p>
          )
        ) : (
          <p className="text-xs text-muted">Type at least 2 letters.</p>
        )}
        <form action={viewAsAction.bind(null, subAccountId, "new")} className="border-t border-line pt-4">
          <Button type="submit" variant="secondary" className="w-full justify-center">
            <UserPlus aria-hidden /> Preview as a new member who has nothing
          </Button>
          <p className="mt-1.5 text-xs text-muted">What someone sees right after signing in, before they buy or join anything: locked courses with their prices and the groups they can join.</p>
        </form>
      </div>
    </Dialog>
  );
}
