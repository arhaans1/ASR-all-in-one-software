import { roomState, webinarRoom } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { notFound } from "next/navigation";
import { Room } from "./room";

export const dynamic = "force-dynamic";
export const metadata = { title: "Webinar", robots: { index: false } };

export default async function RoomPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const room = await withService(getDatabase(), (tx) => webinarRoom(tx, token));
  if (!room) notFound();
  const w = room.webinar;
  const state = roomState({ kind: w.kind, startsAt: null, dailyTimes: [], timezone: w.timezone, durationMinutes: w.duration_minutes, replayHours: w.replay_hours }, new Date(room.session_at));
  return <Room token={token} room={room} initialPhase={state.phase} serverNow={Date.now()} />;
}
