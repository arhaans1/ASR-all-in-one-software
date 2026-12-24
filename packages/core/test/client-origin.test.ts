import { contacts, domains, messagingChannels, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDocumentSigner,
  availableSlots,
  bookAppointment,
  clientOrigins,
  clientOriginsForRun,
  clientPageUrl,
  clientPublicOrigin,
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createBroadcast,
  createCalendar,
  createContact,
  createDocument,
  createPaymentRequest,
  createSubAccount,
  createTriggerLink,
  createWebinar,
  createWorkflow,
  emailDesignSchema,
  getBusyTimes,
  getCalendar,
  getPublicCalendar,
  linkOnClientDomain,
  manageToken,
  memberPortalUrl,
  publishDocument,
  registerForWebinar,
  requestBillingDetails,
  runAppointmentReminders,
  runBroadcasts,
  runDueWorkflows,
  runWebinarReminders,
  saveBroadcast,
  saveEmailSettings,
  saveReviewSettings,
  saveWorkflow,
  sendBroadcastTest,
  sendDocument,
  sendReviewRequest,
  sendToSigner,
  setAppointmentOrigin,
  setWorkflowStatus,
  shareLinkUrl,
  startBroadcast,
  textOnClientDomain,
  unsubscribe,
  unsubscribeToken,
  updateCalendar,
  updateCalendarNotifications,
  updateWebinar,
  type ClientOrigins,
  type MailMessage,
  type TransportFactory,
} from "../src";

// Links to a client's own audience open on the client's working domain (docs/FUNNELS.md "Links in messages on the client's
// domain"): the shared lookup, and every message that carries one, for accounts with a working domain, without one, with
// one that isn't verified or has a problem, and with a member portal's domain only.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const APP = "https://crm.example.test";
process.env.APP_URL = APP;

let t: TestDb;
let owner: string;
let agencyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}-${randomUUID()}@t>` }) });
const whatsapps: string[] = [];
const fetchFake = (async (url: string, init?: RequestInit) => {
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: `+9190000${String(whatsapps.length + phone++).padStart(5, "0")}` });
  whatsapps.push(String(init?.body));
  return Response.json({ messages: [{ id: `wamid.${randomUUID()}` }] });
}) as unknown as typeof fetch;
let phone = 10_000;

/** Where each account's links must open: `links` for shared links, `pages` for its published pages. */
const CASES = {
  "a working domain": { links: "https://www.coach-own.test", pages: "https://www.coach-own.test" },
  "no domain": { links: APP, pages: null },
  "a domain that isn't verified yet": { links: APP, pages: null },
  "a domain with an error": { links: APP, pages: null },
  "only a member portal's domain": { links: "https://members.coach-portal.test", pages: null },
} as const;
type Case = keyof typeof CASES;
const ids = {} as Record<Case, string>;
const scope = (c: Case) => ({ agencyId, subAccountId: ids[c], userId: owner });
const add = (sub: string, hostname: string, status: string, day: number, purpose = "site") =>
  t.admin.insert(domains).values({ agencyId, subAccountId: sub, hostname, status, purpose, createdAt: new Date(Date.UTC(2026, 0, day)) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  for (const c of Object.keys(CASES) as Case[]) ids[c] = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  // An older domain that isn't verified is never picked over the working one.
  await add(ids["a working domain"], "old-pending.test", "pending", 1);
  await add(ids["a working domain"], "www.coach-own.test", "active", 2);
  await add(ids["a working domain"], "second.coach-own.test", "active", 3);
  await add(ids["a working domain"], "members.coach-own.test", "active", 1, "portal");
  await add(ids["a domain that isn't verified yet"], "waiting.test", "pending", 1);
  await add(ids["a domain with an error"], "broken.test", "error", 1);
  await add(ids["only a member portal's domain"], "members.coach-portal.test", "active", 1, "portal");
  for (const c of Object.keys(CASES) as Case[]) {
    await as((tx) => connectEmailChannel(tx, scope(c), { address: "hi@coach.test", displayName: "Coach", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    await as((tx) => saveEmailSettings(tx, ids[c], { provider: "custom_smtp", physicalAddress: "12 MG Road, Pune" }));
  }
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  mails.length = 0;
  whatsapps.length = 0;
});

describe("which address an account's links open on", () => {
  it.each(Object.entries(CASES))("%s", async (c, want) => {
    const o = await run((tx) => clientOrigins(tx, ids[c as Case]));
    expect(o).toEqual({ ...want, app: APP, own: want.links !== APP });
    expect(await as((tx) => clientPublicOrigin(tx, ids[c as Case]))).toBe(want.links); // the same for the team
  });

  it("the site the visitor was on is kept while it's a working domain of the account; anything else isn't", async () => {
    const sub = ids["a working domain"];
    const at = (preferred: string) => run((tx) => clientOrigins(tx, sub, { preferred }));
    expect(await at("https://second.coach-own.test")).toMatchObject({ links: "https://second.coach-own.test", pages: "https://second.coach-own.test" });
    // On the member portal's domain: shared links work there, pages don't.
    expect(await at("https://members.coach-own.test")).toMatchObject({ links: "https://members.coach-own.test", pages: "https://www.coach-own.test" });
    for (const other of [APP, "https://old-pending.test", "https://members.coach-portal.test", "https://evil.test", "not a url", ""])
      expect((await at(other)).links, other).toBe("https://www.coach-own.test");
    // An account without one never sends links on an address that isn't its own.
    expect((await run((tx) => clientOrigins(tx, ids["no domain"], { preferred: "https://www.coach-own.test" }))).links).toBe(APP);
  });

  it("the agency's own app domain is used only while it works and the account has no domain", async () => {
    const at = (c: Case) => run((tx) => clientPublicOrigin(tx, ids[c], "https://app.agency.test"));
    expect(await at("no domain")).toBe(APP);
    await t.admin.execute(sql`update agencies set branding = coalesce(branding, '{}'::jsonb) || '{"appDomain":"app.agency.test","appDomainStatus":"active"}'::jsonb where id = ${agencyId}`);
    expect(await at("no domain")).toBe("https://app.agency.test");
    expect(await at("a working domain")).toBe("https://www.coach-own.test");
    await t.admin.execute(sql`update agencies set branding = branding || '{"appDomainStatus":"pending"}'::jsonb where id = ${agencyId}`);
    expect(await at("no domain")).toBe(APP);
  });

  it("follows the domain's status, and a run looks each account up once", async () => {
    const sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Changing" }));
    const now = () => run((tx) => clientPublicOrigin(tx, sub));
    expect(await now()).toBe(APP);
    await add(sub, "changing.test", "pending", 1);
    expect(await now()).toBe(APP);
    await t.admin.update(domains).set({ status: "active" }).where(eq(domains.hostname, "changing.test"));
    expect(await now()).toBe("https://changing.test");
    let lookups = 0;
    const originsFor = clientOriginsForRun((fn) => (lookups++, run(fn)));
    expect((await Promise.all([originsFor(sub), originsFor(sub), originsFor(sub)])).map((o) => o.links)).toEqual(Array(3).fill("https://changing.test"));
    expect(lookups).toBe(1);
    await t.admin.delete(domains).where(eq(domains.hostname, "changing.test"));
    expect(await now()).toBe(APP);
  });

  it("a lookup that fails never stops a message: its links stay on the app's address", async () => {
    // A visitor's connection can't call the lookup.
    const o = await withAnon(t.admin, async (tx) => {
      const r = await clientOrigins(tx, ids["a working domain"]);
      await tx.execute(sql`select 1`); // the transaction still works
      return r;
    });
    expect(o).toEqual({ links: APP, pages: null, app: APP, own: false });
    expect((await run((tx) => clientOrigins(tx, "not-an-id"))).links).toBe(APP);
    // Someone who can't open the account isn't told its domain.
    const stranger = await t.createUser("stranger@example.com");
    expect((await as((tx) => clientOrigins(tx, ids["a working domain"]), stranger)).links).toBe(APP);
  });
});

describe("links written into a message", () => {
  const sub = "11111111-2222-4333-8444-555555555555";
  const own: ClientOrigins = { links: "https://coach.test", pages: "https://coach.test", app: APP, own: true };
  it("move onto the client's domain; the rest of the text, the team's links and other sites stay", () => {
    expect(textOnClientDomain(`Pay: ${APP}/pay/abc?asr_x=1&y=2. Page (${APP}/p/${sub}/offer#buy), "${APP}/book/9"`, own, sub)).toBe(
      'Pay: https://coach.test/pay/abc?asr_x=1&y=2. Page (https://coach.test/offer#buy), "https://coach.test/book/9"',
    );
    expect(textOnClientDomain(`<a href="${APP}/l/x.y.z">Go</a>`, own, sub)).toBe('<a href="https://coach.test/l/x.y.z">Go</a>');
    for (const same of [`${APP}/s/${sub}/contacts/1`, `${APP}/login`, `${APP}/p/99999999-2222-4333-8444-555555555555/offer`, `https://other.test/pay/abc`, `${APP}.evil.test/pay/abc`, "no links"])
      expect(textOnClientDomain(same, own, sub)).toBe(same);
    const portal: ClientOrigins = { links: "https://members.test", pages: null, app: APP, own: true };
    expect(textOnClientDomain(`${APP}/pay/a ${APP}/p/${sub}/offer`, portal, sub)).toBe(`https://members.test/pay/a ${APP}/p/${sub}/offer`);
    expect(textOnClientDomain(`${APP}/pay/a`, { links: APP, pages: null, app: APP, own: false }, sub)).toBe(`${APP}/pay/a`);
  });

  it("page and share links", () => {
    expect(clientPageUrl(own, sub, "offer")).toBe("https://coach.test/offer");
    expect(clientPageUrl({ ...own, pages: null }, sub, "offer")).toBe(`${APP}/p/${sub}/offer`);
    expect(shareLinkUrl({ kind: "page", path: `/p/${sub}/offer` }, own, sub)).toBe("https://coach.test/offer");
    expect(shareLinkUrl({ kind: "product", path: "/pay/1" }, own, sub)).toBe("https://coach.test/pay/1");
    const move = (pages?: boolean) => linkOnClientDomain(`${APP}/p/${sub}/offer`, { appOrigin: APP, domainOrigin: "https://coach.test", subAccountId: sub, pages });
    expect([move(), move(false)]).toEqual(["https://coach.test/offer", `${APP}/p/${sub}/offer`]);
  });
});

/** Every app or client address in a message: all must be the one the account's links open on. */
const hosts = (m: { text?: unknown; html?: unknown; headers?: unknown } | string) =>
  new Set([...(typeof m === "string" ? m : `${m.text} ${m.html} ${JSON.stringify(m.headers ?? {})}`).matchAll(/https:\/\/[a-z0-9.-]*(?:crm\.example|coach-own|coach-portal|waiting|broken|old-pending)\.test/g)].map((x) => x[0]));
const own = (c: Case) => new Set([CASES[c].links]);

describe.each(Object.keys(CASES) as Case[])("an account with %s", (c) => {
  const want = CASES[c];
  let n = 0;
  const person = async (tags: string[] = []) => (await as((tx) => createContact(tx, scope(c), { firstName: "Asha", email: `asha${++n}@buyer.test`, phone: `+9198${String(Object.keys(CASES).indexOf(c) * 1000 + n).padStart(8, "0")}`, tags }))).id;

  const unsubscribeLinks = (m: MailMessage, contactId: string) => {
    const token = unsubscribeToken(contactId);
    expect(m.text).toContain(`Unsubscribe: ${want.links}/u/${token}`);
    expect(m.headers).toMatchObject({ "List-Unsubscribe": `<${want.links}/api/unsubscribe/${token}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    if (m.html) expect(m.html).toContain(`href="${want.links}/u/${token}"`);
  };

  it("broadcasts: unsubscribe links and headers, trigger links and links pasted from the app", async () => {
    const contactId = await person(["news"]);
    await as((tx) => createTriggerLink(tx, scope(c), { name: "Offer", destinationUrl: "https://example.com/offer" }));
    const pasted = `${APP}/pay/${randomUUID()}`;
    const send = async (data: object) => {
      const id = await as((tx) => createBroadcast(tx, scope(c), "News"));
      await as((tx) => saveBroadcast(tx, ids[c], id, { name: "News", subject: "News", body: "", design: null, audience: { tags: ["news"], excludeTags: [] }, ...data } as never));
      await as((tx) => startBroadcast(tx, ids[c], id, APP, null));
      expect(await runBroadcasts(run, { transport })).toMatchObject({ sent: 1 });
      return { id, m: mails.at(-1)! };
    };
    const { m, id } = await send({ body: `Hi! {{trigger_link.offer}} or ${pasted} or ${APP}/p/${ids[c]}/offer` });
    unsubscribeLinks(m, contactId);
    expect(m.text).toContain(`${want.links}/l/`);
    expect(m.text).toContain(pasted.replace(APP, want.links));
    expect(m.text).toContain(want.pages ? `${want.pages}/offer` : `${APP}/p/${ids[c]}/offer`);
    if (want.pages || want.links === APP) expect(hosts(m)).toEqual(own(c));

    const block = emailDesignSchema.parse({ blocks: [{ id: "b", type: "button", label: "Pay", url: pasted, align: "center" }] });
    const designed = await send({ design: block });
    unsubscribeLinks(designed.m, contactId);
    expect(designed.m.html).toContain(`href="${pasted.replace(APP, want.links)}"`);
    expect(hosts(designed.m)).toEqual(own(c));
    const html = await send({ design: emailDesignSchema.parse({ kind: "html", html: `<p>Hi</p><a href="${pasted}">Pay</a>` }) });
    unsubscribeLinks(html.m, contactId);
    expect(hosts(html.m)).toEqual(own(c));

    // The test copy looks like what recipients get.
    await as((tx) => sendBroadcastTest(tx, run, { subAccountId: ids[c], userId: owner }, id, "owner@example.com", { transport }));
    expect(mails.at(-1)!.text).toContain(pasted.replace(APP, want.links));
  });

  it("automation emails and WhatsApp", async () => {
    await as((tx) => connectWhatsAppChannel(tx, scope(c), { phoneNumberId: String(1_000_000_000 + phone++), accessToken: "EAAG".padEnd(40, "x"), appSecret: "secret_secret_123" }, fetchFake));
    const pasted = `${APP}/book/${randomUUID()}`;
    const wf = await as((tx) => createWorkflow(tx, scope(c), "Welcome"));
    await as((tx) =>
      saveWorkflow(tx, ids[c], wf, {
        name: "Welcome",
        trigger: { type: "tag_added", tag: "welcome" },
        steps: [
          { id: "a", type: "send_email", subject: "Welcome", body: `Hi! {{trigger_link.offer}} ${pasted}` },
          { id: "b", type: "send_email", subject: "Designed", body: "x", design: emailDesignSchema.parse({ kind: "html", html: `<a href="${pasted}">Book</a>` }) },
          { id: "c", type: "send_whatsapp_template", template: "hello", language: "en", params: ["{{trigger_link.offer}}", pasted] },
        ],
      }),
    );
    await as((tx) => setWorkflowStatus(tx, ids[c], wf, "active"));
    const contactId = await person(["welcome"]);
    expect(await runDueWorkflows(run, { transport, fetch: fetchFake })).toMatchObject({ claimed: 1, failed: 0 });
    expect(mails).toHaveLength(2);
    for (const m of mails) {
      unsubscribeLinks(m, contactId);
      expect(hosts(m)).toEqual(own(c));
    }
    expect(whatsapps).toHaveLength(1);
    expect(whatsapps[0]).toContain(`${want.links}/l/`);
    expect(hosts(whatsapps[0]!)).toEqual(own(c));
  });

  it("booking emails: the reschedule / cancel link, also for a booking made on the app's address", async () => {
    const calendarId = await as((tx) => createCalendar(tx, scope(c), "Consultation"));
    const day = [{ start: "00:00", end: "23:45" }];
    const week = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, day]));
    const now = (await as((tx) => getCalendar(tx, ids[c], calendarId)))!;
    await as((tx) => updateCalendar(tx, ids[c], calendarId, { ...now, description: "", location: "", confirmationMessage: "", status: "active", minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 30, maxDaysAhead: 14, weeklyHours: week, hostName: "", hostPhotoUrl: "", redirectUrl: "" } as never));
    await as((tx) => updateCalendarNotifications(tx, ids[c], calendarId, { email: true }));
    const cal = (await withAnon(t.admin, (tx) => getPublicCalendar(tx, calendarId)))!;
    const busy = await withAnon(t.admin, (tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 14 * 86_400_000)));
    const slot = [...availableSlots(cal, busy).values()].flat().at(-1)!;
    const { appointmentId } = await withAnon(t.admin, (tx) => bookAppointment(tx, calendarId, { startsAt: new Date(slot).toISOString(), name: "Riya", email: "riya@buyer.test", phone: "", notes: "" }));
    await run((tx) => setAppointmentOrigin(tx, appointmentId, APP));
    await runAppointmentReminders(run, { transport, fetch: fetchFake });
    expect(mails.at(-1)!.text).toContain(`${want.links}/book/manage/${manageToken(appointmentId)}`);
    expect(hosts(mails.at(-1)!)).toEqual(own(c));
  });

  it("webinar confirmations and join links", async () => {
    const id = await as((tx) => createWebinar(tx, scope(c), "Masterclass"));
    const startsAt = new Date(Date.now() + 2 * 3_600_000);
    startsAt.setSeconds(0, 0);
    await as((tx) => updateWebinar(tx, ids[c], id, { title: "Masterclass", description: "", kind: "live", status: "published", videoUrl: "https://youtu.be/dQw4w9WgXcQ", durationMinutes: 60, timezone: "Asia/Kolkata", dailyTimes: [], interactions: [], replayHours: 24, tags: [], startsAt: startsAt.toISOString() } as never));
    const token = await run((tx) => registerForWebinar(tx, id, { name: "Riya", email: "riya2@buyer.test", phone: "", sessionAt: startsAt.toISOString() }, APP));
    expect(await runWebinarReminders(run, { transport })).toMatchObject({ sent: 1 });
    expect(mails.at(-1)!.text).toContain(`${want.links}/w/room/${token}`);
    expect(hosts(mails.at(-1)!)).toEqual(own(c));
  });

  it("documents, signers, payment requests, billing forms and review requests", async () => {
    await t.admin.insert(messagingChannels).values({ agencyId, subAccountId: ids[c], kind: "whatsapp_qr", address: `+9197${String(phone++).padStart(8, "0")}`, encryptedSecret: "x" });
    const contactId = await person();
    const partner = await person();
    const doc = await as((tx) => createDocument(tx, scope(c), { kind: "contract", contactId, body: "We agree.", gstMode: "non_gst" }));
    const signer = await as((tx) => addDocumentSigner(tx, scope(c), doc, partner));
    expect(await as((tx) => publishDocument(tx, ids[c], doc, APP))).toMatch(new RegExp(`^${want.links}/doc/`));
    const channel = "whatsapp_qr" as const;
    const sent = [
      await as((tx) => sendDocument(tx, scope(c), doc, { channel, origin: APP })),
      await as((tx) => sendToSigner(tx, scope(c), doc, signer, { channel, origin: APP })),
      await as((tx) => requestBillingDetails(tx, scope(c), { contactId, channel, origin: APP })),
    ];
    for (const s of sent) {
      expect(s.link.startsWith(`${want.links}/`)).toBe(true);
      expect(s.queued!.body).toContain(s.link);
    }
    expect((await as((tx) => createPaymentRequest(tx, scope(c), contactId, { description: "Session", amount: "500", gstRate: "0" } as never, APP))).link.startsWith(`${want.links}/`)).toBe(true);
    await as((tx) => saveReviewSettings(tx, scope(c), { reviewUrl: "https://g.page/r/coach/review", message: "Rate us: {{link}}", emailSubject: "" }));
    const review = await as((tx) => sendReviewRequest(tx, scope(c), { contactId, channel, origin: APP }));
    expect(review.queued!.body).toMatch(new RegExp(`^Rate us: ${want.links}/rate/`));
  });

  it("the member portal's own address follows the same rule", async () => {
    const url = await run((tx) => memberPortalUrl(tx, ids[c], APP));
    // Its own portal domain at "/", else the account's site domain or the app's address with /learn/<portal>.
    if (c === "a working domain") expect(url).toBe("https://members.coach-own.test");
    else if (c === "only a member portal's domain") expect(url).toBe(want.links);
    else expect(url.startsWith(`${want.links}/learn/`)).toBe(true);
  });

  it("an unsubscribe link sent earlier on the app's address still works", async () => {
    const contactId = await person();
    // The link only carries a signed contact id: nothing about the address it was sent on.
    const link = new URL(`${APP}/u/${unsubscribeToken(contactId)}`);
    expect(await run((tx) => unsubscribe(tx, link.pathname.split("/").pop()!))).toBe("Coach");
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, contactId)))[0]!.unsubscribedAt).toBeInstanceOf(Date);
  });
});
