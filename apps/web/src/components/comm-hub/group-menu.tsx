"use client";

import type { CommGroup } from "@asr/core/comm-hub-client";
import { Archive, ArchiveRestore, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { DropdownItem } from "@/components/ui/overlay";
import { archiveCommGroupAction, updateCommGroupAction } from "./actions";
import { GroupDialog } from "./hub-rail";

const EDIT_EVENT = "comm-hub:edit-group";

/**
 * The group owner's items in a group's ⋯ menu: edit the name and members, archive or bring back. The menu's content
 * goes away when it closes, so "Edit group" asks the `GroupEditor` beside the pane to open its dialog.
 */
export function GroupMenu({ agencyId, group }: { agencyId: string; group: CommGroup }) {
  const router = useRouter();
  return (
    <>
      <DropdownItem onSelect={() => window.dispatchEvent(new CustomEvent(EDIT_EVENT, { detail: group.id }))}><Pencil /> Edit group</DropdownItem>
      <DropdownItem
        danger={!group.archived}
        onSelect={async () => {
          if (!group.archived && !window.confirm(`Archive “${group.name}”? Its messages stay; nobody can post until you bring it back.`)) return;
          const r = await archiveCommGroupAction(agencyId, group.id, !group.archived);
          if ("error" in r) window.alert(r.error);
          router.refresh();
        }}
      >
        {group.archived ? <><ArchiveRestore /> Bring back group</> : <><Archive /> Archive group</>}
      </DropdownItem>
    </>
  );
}

/** The "Edit group" dialog, opened from `GroupMenu`. */
export function GroupEditor({ agencyId, group, teammates, me }: { agencyId: string; group: CommGroup; teammates: { user_id: string; name: string }[]; me: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onEdit = (e: Event) => (e as CustomEvent<string>).detail === group.id && setOpen(true);
    window.addEventListener(EDIT_EVENT, onEdit);
    return () => window.removeEventListener(EDIT_EVENT, onEdit);
  }, [group.id]);
  if (!open) return null;
  return (
    <GroupDialog
      agencyId={agencyId}
      teammates={teammates}
      me={me}
      onClose={() => setOpen(false)}
      onDone={() => (setOpen(false), router.refresh())}
      edit={{ id: group.id, name: group.name, members: group.members, save: (name, members) => updateCommGroupAction(agencyId, group.id, name, members) }}
    />
  );
}
