/**
 * "Notify team" on WhatsApp (docs/AUTOMATIONS.md "Notify team on WhatsApp"): messages to the team's own phones, from a
 * number linked by QR code or the official WhatsApp API. They never touch contacts, conversations or messages: only
 * team_whatsapp_sends keeps what went out (delivery status, the 24-hour window). Everything is said in `notes` for the run's
 * log; a missing number or a failed send never stops the automation.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { sendWhatsAppTemplate, sendWhatsAppText } from "./messaging-providers";
import { countryFromTimeZone, DEFAULT_COUNTRY, isCountryCode, teamPhone, type CountryCode } from "./phone";
import { workerClient, workerConfig } from "./whatsapp-qr";

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
export type TeamWhatsAppVia = "qr" | "api";
export type TeamWhatsAppSettings = {
  whatsappVia: TeamWhatsAppVia;
  /** QR: "default" or a number's id. */
  whatsappNumber: string;
  whatsappBackup: "none" | TeamWhatsAppVia;
  template: string;
  language: string;
  params: string[];
  header: string;
  urlButtons: { index: number; param: string }[];
};
export type TeamWhatsAppPerson = { userId: string | null; name: string; phone: string | null; /** Fills merge fields for this person. */ say: (t: string) => string };
/** failed: people who were tried on WhatsApp, or couldn't be, because of the sending side. */
export type TeamWhatsAppOutcome = { sent: number; failed: number; notes: string[] };

const DAY_MS = 24 * 60 * 60 * 1000;
export const VIA_LABEL: Record<TeamWhatsAppVia, string> = { qr: "WhatsApp (QR)", api: "the official WhatsApp API" };

/** {{recipient.*}}: the team member a message goes to. A name we only know as an email address isn't used as one. */
export function recipientFields(p: { name: string; email?: string | null; phone?: string | null } | null): Record<string, string> {
  const name = (p?.name ?? "").trim();
  const real = name && !name.includes("@") && name !== "Team member" ? name : "";
  return { first_name: real.split(/\s+/)[0] ?? "", name: real, email: p?.email ?? "", phone: p?.phone ?? "" };
}

/** Template variables can't hold line breaks, tabs or long runs of spaces (Meta refuses the message). */
export const templateText = (v: string) =>
  v.split(/\s*[\r\n]+\s*/).filter(Boolean).join(", ").replace(/:,\s/g, ": ").replace(/\t+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 900);

type Line = { via: TeamWhatsAppVia; id: string; own: string | null; country: CountryCode | null; phoneNumberId: string; token: string };
type ChannelRow = { id: string; kind: string; address: string; settings: Record<string, unknown> | null; encrypted_secret: string; sub_account_id: string };

/** The number to send from, or why it can't be used. The chosen one only: never another number or the other kind. */
async function openLine(run: Run, subAccountId: string, via: TeamWhatsAppVia, number: string, env?: Record<string, string | undefined>): Promise<Line | { down: string }> {
  const chosen = via === "qr" && number !== "default" ? number : null;
  const [ch] = await run((tx) =>
    tx.execute<ChannelRow>(sql`select * from app.get_messaging_channel(${chosen}::uuid, ${chosen ? null : subAccountId}::uuid, ${via === "qr" ? "whatsapp_qr" : "whatsapp"})`),
  );
  const mine = ch && ch.sub_account_id === subAccountId && ch.kind === (via === "qr" ? "whatsapp_qr" : "whatsapp") ? ch : null;
  if (!mine) return { down: chosen ? "the chosen WhatsApp (QR) number is no longer linked" : `${VIA_LABEL[via]} isn't connected` };
  const own = /\d{6}/.test(mine.address.replace(/\D/g, "")) ? teamPhone(mine.address.trim().startsWith("+") ? mine.address : `+${mine.address.replace(/\D/g, "")}`) : null;
  const label = own ? `${VIA_LABEL[via]} number ${own}` : `the ${chosen ? "chosen" : "default"} WhatsApp (QR) number`;
  if (via === "qr") {
    if (!workerConfig(env ?? process.env)) return { down: "WhatsApp (QR) isn't set up on the server" };
    if (mine.settings?.status !== "connected") return { down: `${label} isn't connected (scan its QR code again)` };
    return { via, id: mine.id, own, country: isCountryCode(mine.settings?.country) ? mine.settings.country : null, phoneNumberId: "", token: "" };
  }
  if (mine.settings?.registration === "pending") return { down: "the official WhatsApp API number isn't registered with WhatsApp yet" };
  try {
    const { accessToken } = JSON.parse(decryptSecret(mine.encrypted_secret)) as { accessToken?: string };
    if (!accessToken || !mine.settings?.phoneNumberId) return { down: "the official WhatsApp API connection is incomplete" };
    return { via, id: mine.id, own, country: null, phoneNumberId: String(mine.settings.phoneNumberId), token: accessToken };
  } catch {
    return { down: "the official WhatsApp API connection couldn't be read: connect it again" };
  }
}

const reason = (error: unknown) => {
  const text = (error instanceof Error ? error.message : "") || "Sending failed";
  return (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|getaddrinfo|aborted|timeout/i.test(text) ? "couldn't reach WhatsApp" : text).replace(/\.$/, "").slice(0, 200);
};

export async function sendTeamWhatsApps(
  run: Run,
  input: {
    enrollmentId: string;
    subAccountId: string;
    stepIndex: number;
    timeZone?: string | null;
    settings: TeamWhatsAppSettings;
    people: TeamWhatsAppPerson[];
    /** The whole message for one person (their `say`). */
    text: (say: (t: string) => string) => string;
  },
  deps: { fetch?: typeof fetch; now?: () => Date; env?: Record<string, string | undefined> } = {},
): Promise<TeamWhatsAppOutcome> {
  const s = input.settings;
  const notes: string[] = [];
  if (!input.people.length) return { sent: 0, failed: 0, notes };
  const f = deps.fetch ?? fetch;
  // The official API's calls have no limit of their own; the QR worker's client sets its own.
  const graph: typeof fetch = (url, init) => f(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) });

  const vias: TeamWhatsAppVia[] = [s.whatsappVia, ...(s.whatsappBackup !== "none" && s.whatsappBackup !== s.whatsappVia ? [s.whatsappBackup] : [])];
  const lines: Line[] = [];
  for (const [n, via] of vias.entries()) {
    const line = await openLine(run, input.subAccountId, via, s.whatsappNumber, deps.env);
    if ("down" in line) notes.push(`${n ? "WhatsApp backup" : "WhatsApp"} not used: ${line.down}`);
    else lines.push(line);
  }

  // One message per phone: people first (in their order), then typed numbers.
  const country = lines.find((l) => l.country)?.country ?? countryFromTimeZone(input.timeZone) ?? DEFAULT_COUNTRY;
  const to = new Map<string, TeamWhatsAppPerson>();
  const none: string[] = [];
  const bad: string[] = [];
  const same: string[] = [];
  for (const p of input.people) {
    if (!p.phone?.trim()) none.push(p.name);
    else {
      const phone = teamPhone(p.phone, country);
      if (!phone) bad.push(p.name);
      else if (to.has(phone)) same.push(`${p.name} (same number as ${to.get(phone)!.name})`);
      else to.set(phone, p);
    }
  }
  if (none.length) notes.push(`no WhatsApp to ${none.join(", ")}: no phone number saved`);
  if (bad.length) notes.push(`no WhatsApp to ${bad.join(", ")}: the phone number isn't valid`);
  if (same.length) notes.push(`sent once for ${same.join(", ")}`);
  if (!lines.length) return { sent: 0, failed: to.size, notes };

  const record = (p: TeamWhatsAppPerson, phone: string, line: Line, r: { status: "sent" | "failed" | "skipped"; providerId?: string; error?: string; template?: string }) =>
    run((tx) =>
      tx.execute(
        sql`select app.workflow_team_whatsapp_record(${input.enrollmentId}, ${JSON.stringify({ step_index: input.stepIndex, user_id: p.userId, recipient: p.name, phone, channel: line.via === "qr" ? "whatsapp_qr" : "whatsapp", channel_id: line.id, template: r.template ?? "", status: r.status, provider_id: r.providerId ?? "", error: r.error ?? "" })}::jsonb)`,
      ),
    ).catch((error) => console.error("team WhatsApp log", error));

  /** Sends through one line; throws the reason it didn't go. */
  const unreachable = new Map<Line, string>();
  const send = async (line: Line, phone: string, p: TeamWhatsAppPerson): Promise<void> => {
    if (line.via === "qr") {
      const text = input.text(p.say).trim().slice(0, 4096);
      try {
        const { id } = await workerClient(f, deps.env).send(line.id, phone, text);
        await record(p, phone, line, { status: "sent", providerId: id });
      } catch (error) {
        const why = reason(error);
        // The worker or its number is down for everybody: don't wait it out again for each person.
        if (/reach the WhatsApp worker|not connected|isn.t connected|not linked|isn.t linked/i.test(why)) unreachable.set(line, why);
        await record(p, phone, line, { status: "failed", error: why });
        throw new Error(why);
      }
      return;
    }
    if (!s.template) {
      const [row] = await run((tx) => tx.execute<{ at: string | Date | null }>(sql`select app.team_whatsapp_last_inbound(${input.subAccountId}::uuid, ${phone}) as at`));
      const at = row?.at ? new Date(row.at).getTime() : 0;
      if ((deps.now?.() ?? new Date()).getTime() - at >= DAY_MS) {
        const why = "they haven't messaged the official WhatsApp number in the last 24 hours, so it needs an approved template";
        await record(p, phone, line, { status: "skipped", error: why });
        throw new Error(why);
      }
    }
    try {
      const id = s.template
        ? await sendWhatsAppTemplate(
            line.phoneNumberId,
            line.token,
            phone,
            {
              name: s.template,
              language: s.language,
              params: s.params.map((x) => templateText(p.say(x))),
              header: s.header ? templateText(p.say(s.header)).slice(0, 60) : null,
              urlButtons: s.urlButtons.map((b) => ({ index: b.index, param: p.say(b.param).trim() })),
            },
            graph,
          )
        : await sendWhatsAppText(line.phoneNumberId, line.token, phone, input.text(p.say).trim().slice(0, 4096), graph);
      await record(p, phone, line, { status: "sent", providerId: id, template: s.template });
    } catch (error) {
      const why = reason(error);
      if (why === "couldn't reach WhatsApp") unreachable.set(line, why);
      await record(p, phone, line, { status: "failed", error: why, template: s.template });
      throw new Error(why);
    }
  };

  let sent = 0;
  let failed = 0;
  const viaBackup: string[] = [];
  const problems = new Map<string, string[]>();
  for (const [phone, p] of to) {
    const why: string[] = [];
    let ok = false;
    for (const line of lines) {
      const down = unreachable.get(line);
      if (down) {
        why.push(down);
        continue;
      }
      try {
        await send(line, phone, p);
        ok = true;
        if (line.via !== s.whatsappVia) viaBackup.push(p.name);
        if (line.own === phone) notes.push(`${p.name}'s number is the one it was sent from, so their phone may not ring`);
        break;
      } catch (error) {
        console.error("team WhatsApp failed", { subAccountId: input.subAccountId, via: line.via, error: (error as Error).message.slice(0, 200) });
        why.push((error as Error).message);
      }
    }
    if (ok) sent += 1;
    else {
      failed += 1;
      const text = [...new Set(why)].join("; backup: ");
      problems.set(text, [...(problems.get(text) ?? []), p.name]);
    }
  }
  if (viaBackup.length) notes.push(`through the backup (${VIA_LABEL[s.whatsappBackup as TeamWhatsAppVia]}) to ${viaBackup.join(", ")}`);
  for (const [why, names] of problems) notes.push(`WhatsApp to ${names.join(", ")} not sent: ${why}`);
  return { sent, failed, notes };
}
