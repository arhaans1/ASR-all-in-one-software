import { describe, expect, it } from "vitest";
import { commRailRead, newerCommRail, type CommRail } from "../src/comm-hub-client";

const row = (conversation_id: string, unread: number, at = "2026-12-21T10:00:00.000Z") => ({ conversation_id, unread, last_message_at: at, last: null });
const rail = (now: string | undefined, unread: { team?: number; group?: number; dm?: number; client?: number; clientDm?: number } = {}): CommRail => ({
  me: "me",
  agency_wide: true,
  can_manage_groups: true,
  team: { ...row("c-team", unread.team ?? 0), members: 3 },
  groups: [{ ...row("c-group", unread.group ?? 0), name: "Design", members: 2 }],
  teammates: [{ ...row("c-dm", unread.dm ?? 0), user_id: "u1", name: "Priya", online: false }],
  clients: [{ ...row("c-client", unread.client ?? 0), sub_account_id: "s1", name: "Smile Dental", mine: true }],
  client_dms: [{ ...row("c-cdm", unread.clientDm ?? 0), sub_account_id: "s1", client_name: "Smile Dental", user_id: "u2", name: "Asha", online: false }],
  ...(now ? { now } : {}),
});

describe("the Client Hub rail's unread badges (no database)", () => {
  it("opening a chat drops its badge at once, to what's unread in its other topics", () => {
    const before = rail("t1", { team: 4, group: 2, dm: 1, client: 7, clientDm: 3 });
    const client = commRailRead(before, "c-client", 2);
    expect(client.clients[0]!.unread).toBe(2);
    // Nothing else changes.
    expect(client.team!.unread).toBe(4);
    expect(client.groups[0]!.unread).toBe(2);
    expect(client.teammates[0]!.unread).toBe(1);
    expect(client.client_dms[0]!.unread).toBe(3);
    expect(commRailRead(before, "c-team", 0).team!.unread).toBe(0);
    expect(commRailRead(before, "c-group", 0).groups[0]!.unread).toBe(0);
    expect(commRailRead(before, "c-dm", 0).teammates[0]!.unread).toBe(0);
    expect(commRailRead(before, "c-cdm", 0).client_dms[0]!.unread).toBe(0);
    // Never raises a count, and the same list comes back when there's nothing to clear.
    expect(commRailRead(before, "c-dm", 5)).toBe(before);
    expect(commRailRead(before, "c-unknown", 0)).toBe(before);
    expect(commRailRead(before, "c-client", -3).clients[0]!.unread).toBe(0);
    // The owner's archived clients too.
    const owner = { ...before, can_archive: true, archived_clients: [{ ...row("c-old", 6), sub_account_id: "s9", name: "Old Client", mine: false }] };
    expect(commRailRead(owner, "c-old", 0).archived_clients![0]!.unread).toBe(0);
    expect(commRailRead(owner, "c-client", 0).archived_clients![0]!.unread).toBe(6);
  });

  it("keeps the newest copy: going Back to a cached page doesn't bring old counts back", () => {
    const fresh = commRailRead(rail("2026-12-21T10:00:05.000Z", { client: 3 }), "c-client", 0);
    const cached = rail("2026-12-21T10:00:00.000Z", { client: 3 });
    expect(newerCommRail(fresh, cached)).toBe(fresh);
    // The same copy again keeps what's on screen (already read there).
    expect(newerCommRail(fresh, rail("2026-12-21T10:00:05.000Z", { client: 3 }))).toBe(fresh);
    const later = rail("2026-12-21T10:00:09.000Z", { client: 1 });
    expect(newerCommRail(fresh, later)).toBe(later);
    // Copies without a time (older servers) are taken as they come.
    expect(newerCommRail(fresh, rail(undefined, { client: 3 })).clients[0]!.unread).toBe(3);
  });
});
