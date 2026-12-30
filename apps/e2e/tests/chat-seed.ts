import { deflateSync } from "node:zlib";
import type { Page } from "@playwright/test";
import { addToTeam, db, eventually, newWorkspace, unique } from "./helpers";

/** A small landscape photo (a sky over a field), so a chat with a picture looks like one. */
export function photo(width = 480, height = 320): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const [r, g, b] = y < height * 0.6 ? [120 + y / 3, 170 + y / 4, 235] : [70 + y / 8, 130 + y / 10, 70];
    for (let x = 0; x < width; x++) raw.set([r, g, b], y * (width * 3 + 1) + 1 + x * 3);
  }
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const v of buf) {
      c ^= v;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Yesterday at 10:00 in the chats' own time zone (India), and minutes after it. */
const yesterday = (minutes: number) => {
  const day = new Date(Date.now() + 5.5 * 3600_000 - 86_400_000).toISOString().slice(0, 10);
  return new Date(Date.parse(`${day}T10:00:00+05:30`) + minutes * 60_000);
};

/**
 * A client's chat with a day of talk in it: two people of the client (Priya, Dev) and the agency's owner, groups of
 * messages, a long one, formatting, a quote, reactions, a thread and emoji-only ones. The agency's brand colour is near-black.
 */
export async function chatSeed(page: Page, label: string) {
  const { agencyId, subAccountId } = await newWorkspace(page, label);
  const emails = { priya: `${unique("priya")}@e2e.test`, dev: `${unique("dev")}@e2e.test` };
  await addToTeam(page, subAccountId, emails.priya, { name: "Priya Nair" });
  await addToTeam(page, subAccountId, emails.dev, { name: "Dev Malhotra" });
  await db`update agencies set branding = branding || '{"primaryColor":"#111111"}'::jsonb where id = ${agencyId}`;
  // Opening the chat makes it.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  const at = await eventually(
    async () => (await db<{ conversation: string; topic: string }[]>`select c.id as conversation, t.id as topic from comm_conversations c join comm_topics t on t.conversation_id = c.id and t.is_default where c.sub_account_id = ${subAccountId} and c.kind = 'client'`)[0],
    "the client's chat",
  );
  const person = async (email: string) => (await eventually(async () => (await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`)[0], email)).id;
  const [me] = await db<{ id: string }[]>`select user_id as id from agency_members where agency_id = ${agencyId} and role = 'owner'`;
  const ids = { me: me!.id, priya: await person(emails.priya), dev: await person(emails.dev) };
  const say = async (who: keyof typeof ids, minutes: number | null, body: string, more: { format?: object[]; replyTo?: string; parent?: string } = {}) =>
    (await db<{ id: string }[]>`insert into comm_messages (agency_id, sub_account_id, conversation_id, topic_id, author_user_id, body, body_format, reply_to_id, parent_id, created_at)
      values (${agencyId}, ${subAccountId}, ${at.conversation}, ${at.topic}, ${ids[who]}, ${body}, ${more.format ? db.json(more.format as never) : null}, ${more.replyTo ?? null}, ${more.parent ?? null}, ${minutes === null ? new Date() : yesterday(minutes)}) returning id`)[0]!.id;
  const react = (message: string, who: keyof typeof ids, emoji: string) =>
    db`insert into comm_reactions (agency_id, sub_account_id, conversation_id, message_id, user_id, emoji) values (${agencyId}, ${subAccountId}, ${at.conversation}, ${message}, ${ids[who]}, ${emoji})`;

  await say("priya", 0, "Good morning team!");
  await say("priya", 1, "Is the new landing page ready to check?");
  const ready = await say("me", 4, "Morning Priya. Yes, it went live last night.");
  await say("me", 5, "All 14 videos start and play, but please do a quick check in the member view. The new module images are upright and the old ones are wide, so see if they look cropped on your phone.");
  await react(ready, "priya", "🎉");
  await react(ready, "dev", "🎉");
  await react(ready, "dev", "👍");
  await say("dev", 30, "Looks great on mine", { replyTo: ready });
  await say("dev", 31, "👍");
  await say("priya", 33, "Ok");
  const when = await say("priya", 34, "Launch is on Friday at 5, right? More at https://example.com/launch-plan", { format: [{ s: 13, e: 19, k: "b" }] });
  await say("me", 40, "Yes, Friday it is", { replyTo: when });
  await say("me", 40.5, "Done");
  await say("priya", 46, "Can you send the banner sizes?", { parent: when });
  await say("me", 47, "Sending them now", { parent: when });
  return { agencyId, subAccountId, emails, ids, ...at, say, react };
}
