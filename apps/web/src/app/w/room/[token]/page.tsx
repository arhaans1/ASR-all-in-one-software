import { awaitsJoinLink, webinarRoom } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { notFound, redirect } from "next/navigation";
import { Room } from "./room";

export const dynamic = "force-dynamic";
export const metadata = { title: { absolute: "Webinar" }, robots: { index: false } };

export default async function RoomPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const room = await withService(getDatabase(), (tx) => webinarRoom(tx, token));
  if (!room) notFound();
  // Held on Zoom, Meet…: the tracked join link logs attendance and sends them there (or asks them to wait for the link).
  if (room.webinar.join_url || awaitsJoinLink(room.webinar)) redirect(`/w/join/${room.webinar.id}?t=${encodeURIComponent(token)}`);
  return <Room token={token} room={room} serverNow={Date.now()} />;
}
