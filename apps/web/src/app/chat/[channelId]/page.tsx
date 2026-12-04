import { publicChatWidget } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ChatRoom } from "./chat-room";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Chat" }, robots: { index: false } };

/** The website chat, shown in the frame that /chat.js opens on the client's site. */
export default async function ChatPage({ params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const widget = await withAnon(getDatabase(), (tx) => publicChatWidget(tx, channelId));
  if (!widget) notFound();
  return <ChatRoom channelId={channelId} widget={widget} />;
}
