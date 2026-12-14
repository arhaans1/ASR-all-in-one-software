"use client";

import { ChevronDown, FolderPlus, Gauge, Link2 } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useState, type ReactNode } from "react";
import { FormDialog } from "@/components/form-dialog";
import { Button } from "@/components/ui/button";
import { DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import type { ActionState } from "@/lib/actions";

/**
 * The Automations header's less-used links in one "More" menu (Trigger links, Lead scoring, New folder), so the header
 * keeps to one row on phones. New folder opens its form from the menu.
 */
export function AutomationsMore({
  base,
  folder,
}: {
  base: string;
  /** Null for people who can't create folders. */
  folder: { description: string; action: (state: ActionState, form: FormData) => Promise<ActionState>; field: ReactNode } | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu
        trigger={
          <Button variant="secondary">
            More <ChevronDown />
          </Button>
        }
      >
        <DropdownItem asChild>
          <Link href={`${base}/links`}>
            <Link2 /> Trigger links
          </Link>
        </DropdownItem>
        <DropdownItem asChild>
          <Link href={`${base}/lead-scoring`}>
            <Gauge /> Lead scoring
          </Link>
        </DropdownItem>
        {folder ? (
          <DropdownItem onSelect={() => setOpen(true)}>
            <FolderPlus /> New folder
          </DropdownItem>
        ) : null}
      </DropdownMenu>
      {folder ? (
        <FormDialog trigger={null} open={open} onOpenChange={setOpen} title="New folder" description={folder.description} action={folder.action} submitLabel="Create" successMessage="Folder created.">
          {folder.field}
        </FormDialog>
      ) : null}
    </>
  );
}
