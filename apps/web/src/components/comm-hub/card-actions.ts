"use server";

import {
  commMeetingInput,
  commTicketInput,
  commTicketProjects,
  createCommMeeting,
  createCommTicket,
  getCommMeetingCard,
  getCommTicketCard,
  markCommMeetingInviteFailed,
  sendCommMeetingInvite,
  setCommTicketStatus,
  syncNotetakerGuests,
  UserFacingError,
  type CommMeetingInput,
  type CommTicketInput,
} from "@asr/core";
import type { CommMeetingCard, CommTicketCard } from "@asr/core/comm-cards-client";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";
import { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
import { sendCommWebhooksSoon } from "@/lib/comm-webhooks";
import { serviceRun } from "@/lib/meetings";
import { asUser } from "@/lib/session";

/**
 * Communication Hub Phase B's actions (docs/COMM-HUB.md "Tickets" and "Meetings"): the agency's team turns a client's
 * message into a ticket, and schedules meetings with guests. Everything runs as the signed-in person (RLS, and the
 * app.comm_* functions check them); only the meeting's calendar invite then runs with the service role.
 */

const uuid = z.uuid();
const id = (v: unknown, what = "that") => {
  const r = uuid.safeParse(v);
  if (!r.success) throw new UserFacingError(`Couldn't find ${what}.`);
  return r.data;
};

/** The client's projects a ticket can go on (read as the person: RLS). */
export async function commTicketProjectsAction(subAccountId: string): Promise<DataResult<{ id: string; name: string }[]>> {
  return runDataAction(() => asUser((tx) => commTicketProjects(tx, id(subAccountId, "that client"))));
}

/** "Create Ticket & Link to Chat": the new ticket's card comes back with it, so the chat shows it at once. */
export async function createCommTicketAction(input: CommTicketInput): Promise<DataResult<CommTicketCard>> {
  return runDataAction(
    () =>
      asUser(async (tx) => {
        const card = await getCommTicketCard(tx, await createCommTicket(tx, commTicketInput.parse(input)));
        if (!card) throw new UserFacingError("Couldn't create the ticket.");
        return card;
      }),
    "createCommTicket",
  );
}

/** The ticket's new status, with its card as saved (the chat shows the change before the save and settles on this). */
export async function setCommTicketStatusAction(ticketId: string, status: string): Promise<DataResult<CommTicketCard | null>> {
  return runDataAction(() =>
    asUser(async (tx) => {
      const tid = id(ticketId, "that ticket");
      await setCommTicketStatus(tx, tid, String(status));
      return getCommTicketCard(tx, tid);
    }),
  );
}

/**
 * "Send Invites & Post in Chat": the meeting is made and posted as the person (app.comm_create_meeting checks them) and
 * its card comes back at once. The invites then go from their own connected calendar after the reply (service role,
 * only for the meeting they just made): the card says "Sending invites…" until the result lands (a realtime ping
 * refreshes it). Without a calendar the card offers the .ics file and Add to calendar.
 */
export async function createCommMeetingAction(input: CommMeetingInput): Promise<DataResult<CommMeetingCard>> {
  return runDataAction(async () => {
    const card = await asUser(async (tx) => {
      const meetingId = await createCommMeeting(tx, commMeetingInput.parse(input));
      return getCommMeetingCard(tx, meetingId);
    });
    if (!card) throw new UserFacingError("Couldn't post the meeting.");
    sendCommWebhooksSoon();
    after(async () => {
      try {
        await withService(getDatabase(), (tx) => sendCommMeetingInvite(tx, card.id));
      } catch (error) {
        console.error("meeting invites failed", error);
        await withService(getDatabase(), (tx) => markCommMeetingInviteFailed(tx, card.id, error)).catch(() => undefined);
      }
      // The event is there and its recording planned: the notetaker goes on it now (the jobs tick does the rest).
      await syncNotetakerGuests(serviceRun, { commMeetingId: card.id, limit: 1 }).catch((error) => console.error("notetaker guest failed", error instanceof Error ? error.message : "error"));
    });
    return card;
  }, "createCommMeeting");
}
