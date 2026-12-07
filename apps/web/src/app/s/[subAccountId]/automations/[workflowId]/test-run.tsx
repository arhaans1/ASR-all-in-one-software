"use client";

import { FlaskConical, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";
import { findTestContactsAction, testWorkflowAction } from "../actions";

type Found = { id: string; name: string; detail: string };

/**
 * "Test" in the workflow builder (docs/AUTOMATIONS-MCP.md "Test run"; GHL's "Test workflow"): runs the automation as
 * saved for one contact within a minute, even while it's a draft or paused, with the waits skipped. Unsaved changes
 * are saved first.
 */
export function TestRun({ subAccountId, workflowId, dirty, saveFirst }: { subAccountId: string; workflowId: string; dirty: boolean; saveFirst: () => Promise<boolean> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [picked, setPicked] = useState<Found | null>(null);
  const [searching, startSearch] = useTransition();
  const [running, startRun] = useTransition();

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(
      () =>
        startSearch(async () => {
          const res = await findTestContactsAction(subAccountId, q);
          if (res.ok) setFound(res.data);
        }),
      q ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [open, q, subAccountId]);

  const runTest = () =>
    startRun(async () => {
      if (!picked) return;
      if (dirty && !(await saveFirst())) return;
      const res = await testWorkflowAction(subAccountId, workflowId, picked.id);
      if (!res.ok) return void toast.error(res.error);
      setOpen(false);
      setPicked(null);
      toast.success(`Test started for ${picked.name}. Its steps show under Activity within a minute; waits are skipped.`, { duration: 10_000 });
      router.refresh();
    });

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Test this automation"
      description="Runs it now for one contact, even as a draft or paused, skipping the waits. The steps really happen: messages are sent and the contact is changed, so test on yourself or a team member."
      trigger={
        <Button size="sm" variant="ghost">
          <FlaskConical /> Test
        </Button>
      }
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="test-contact-search">Contact</Label>
          <Input id="test-contact-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, email or phone" autoComplete="off" />
        </div>
        <ul className="max-h-60 space-y-1 overflow-y-auto" role="listbox" aria-label="Contacts to test with">
          {searching && !found.length ? (
            <li className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Searching…</li>
          ) : found.length === 0 ? (
            <li className="text-sm text-muted">No contacts found.</li>
          ) : (
            found.map((c) => (
              <li key={c.id} role="option" aria-selected={picked?.id === c.id}>
                <button
                  type="button"
                  onClick={() => setPicked(c)}
                  className={cn("w-full rounded-lg border px-3 py-2 text-left text-sm", picked?.id === c.id ? "border-brand bg-brand/5" : "border-line hover:border-brand/50")}
                >
                  <span className="font-medium">{c.name}</span>
                  {c.detail ? <span className="block text-xs text-muted">{c.detail}</span> : null}
                </button>
              </li>
            ))
          )}
        </ul>
        {dirty ? <p className="text-xs text-muted">Your changes are saved before the test starts.</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={runTest} disabled={!picked || running}>
            {running ? <Loader2 className="animate-spin" /> : <FlaskConical />} {picked ? `Test with ${picked.name}` : "Pick a contact"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
