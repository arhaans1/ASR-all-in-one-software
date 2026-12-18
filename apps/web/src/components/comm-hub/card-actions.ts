"use server";

import {
  commMeetingInput,
  commTicketInput,
  commTicketProjects,
  createCommMeeting,
  createCommTicket,
  sendCommMeetingInvite,
  setCommTicketStatus,
  UserFacingError,
  type CommMeetingInput,
  type CommTicketInput,
} from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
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

/** "Create Ticket & Link to Chat". */
export async function createCommTicketAction(input: CommTicketInput): Promise<DataResult<string>> {
  return runDataAction(() => asUser((tx) => createCommTicket(tx, commTicketInput.parse(input))), "createCommTicket");
}

export async function setCommTicketStatusAction(ticketId: string, status: string): Promise<DataResult<null>> {
  return runDataAction(async () => (await asUser((tx) => setCommTicketStatus(tx, id(ticketId, "that ticket"), String(status))), null));
}

/**
 * "Send Invites & Post in Chat": the meeting is made and posted as the person (app.comm_create_meeting checks them),
 * then the invites go from their own connected calendar (service role, only for the meeting they just made). Without
 * a calendar the card offers the .ics file and Add to calendar.
 */
export async function createCommMeetingAction(input: CommMeetingInput): Promise<DataResult<{ id: string; invites: "sent" | "no_calendar" | "failed" | "skipped" }>> {
  return runDataAction(async () => {
    const meetingId = await asUser((tx) => createCommMeeting(tx, commMeetingInput.parse(input)));
    const invites = await withService(getDatabase(), (tx) => sendCommMeetingInvite(tx, meetingId)).catch((error) => {
      console.error("meeting invites failed", error);
      return "failed" as const;
    });
    return { id: meetingId, invites };
  }, "createCommMeeting");
}
