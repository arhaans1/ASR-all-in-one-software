"use server";

import {
  deleteMeeting, getMeeting, getNotetakerSetup, listMeetings, recordHubMeeting, recordMeeting, recordMeetingInput, retryMeeting, setNotetakerName, stopMeeting,
  type MeetingEntry, type MeetingTranscript, type NotetakerSetup,
} from "@asr/core";
import { after } from "next/server";
import { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
import { kickMeetings } from "@/lib/meetings";
import { asUser } from "@/lib/session";

/** Meeting recordings (docs/NOTETAKER.md), as the signed-in person: RLS and app.meeting_* decide who may. */

const uuid = z.uuid();
const filterInput = z.object({ subAccountId: z.uuid(), contactId: z.uuid().nullable(), kind: z.enum(["client", "internal"]).nullable(), search: z.string().max(200) });

export async function meetingsAction(filter: z.input<typeof filterInput>): Promise<DataResult<{ entries: MeetingEntry[]; setup: NotetakerSetup | null }>> {
  return runDataAction(async () => {
    const f = filterInput.parse(filter);
    return asUser(async (tx) => ({
      entries: await listMeetings(tx, { subAccountId: f.subAccountId, contactId: f.contactId ?? undefined, kind: f.kind, search: f.search }),
      setup: await getNotetakerSetup(tx, f.subAccountId),
    }));
  }, "meetings");
}

export async function meetingTranscriptAction(id: string): Promise<DataResult<MeetingTranscript | null>> {
  return runDataAction(async () => (await asUser((tx) => getMeeting(tx, uuid.parse(id))))?.transcript ?? null, "meetingTranscript");
}

export async function recordMeetingAction(subAccountId: string, input: z.input<typeof recordMeetingInput>): Promise<DataResult<string>> {
  return runDataAction(() => asUser((tx) => recordMeeting(tx, uuid.parse(subAccountId), input)), "recordMeeting");
}

export async function recordHubMeetingAction(commMeetingId: string): Promise<DataResult<void>> {
  return runDataAction(() => asUser((tx) => recordHubMeeting(tx, uuid.parse(commMeetingId))), "recordHubMeeting");
}

/** Whether meetings scheduled in the Client Hub can be recorded, for Schedule Meeting's checkbox. */
export async function hubNotetakerAction(subAccountId: string): Promise<DataResult<boolean>> {
  return runDataAction(async () => (await asUser((tx) => getNotetakerSetup(tx, uuid.parse(subAccountId))))?.hub ?? false, "hubNotetaker");
}

export async function stopMeetingAction(id: string): Promise<DataResult<void>> {
  return runDataAction(() => asUser((tx) => stopMeeting(tx, uuid.parse(id))), "stopMeeting");
}

export async function deleteMeetingAction(id: string): Promise<DataResult<void>> {
  return runDataAction(() => asUser((tx) => deleteMeeting(tx, uuid.parse(id))), "deleteMeeting");
}

export async function retryMeetingAction(id: string): Promise<DataResult<void>> {
  return runDataAction(async () => {
    await asUser((tx) => retryMeeting(tx, uuid.parse(id)));
    after(() => kickMeetings());
  }, "retryMeeting");
}

export async function setNotetakerNameAction(agencyId: string, name: string): Promise<DataResult<void>> {
  return runDataAction(() => asUser((tx) => setNotetakerName(tx, uuid.parse(agencyId), z.string().max(200).parse(name))), "setNotetakerName");
}
