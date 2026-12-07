import { billingDocumentSigners, contactNotes, messagingChannels, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDocumentSigner,
  countersignDocument,
  createAgency,
  createContact,
  createDocument,
  createSubAccount,
  getDocument,
  getPublicDocument,
  getSignerDocument,
  listDocumentSigners,
  publishDocument,
  removeDocumentSigner,
  respondAsSigner,
  respondToDocument,
  saveTaxProfile,
  sendToSigner,
  signerLink,
  updateDocument,
  verifyDocumentToken,
  verifySignerToken,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const SIG = "signature:v1:M10,10L50,40L90,20L120,60";
const ORIGIN = "https://crm.example.com";
const tokenOf = (link: string) => link.split("/").pop()!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
  await as((tx) => saveTaxProfile(tx, { agencyId, subAccountId }, { gstin: "27ABCDE1234F1Z0", legalName: "ASR Media Pvt Ltd", address: "Pune", hsnSac: "998361", gstRate: 18, invoicePrefix: "ASR" }));
  await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "whatsapp_qr", address: "+919800000000", encryptedSecret: "x" });
});
afterAll(async () => {
  await t?.cleanup();
});

async function contract(clientFirstName: string) {
  const client = await as((tx) => createContact(tx, scope(), { firstName: clientFirstName, lastName: "Client", phone: `+9198${Math.floor(10_000_000 + Math.random() * 89_999_999)}` }));
  const id = await as((tx) => createDocument(tx, scope(), { kind: "contract", contactId: client.id, body: "We agree.", gstMode: "non_gst" }));
  return { client, id };
}

describe("more signers and countersigning", () => {
  it("waits for every signer and the countersignature, then turns signed; each signer has their own link", async () => {
    const { client, id } = await contract("Ravi");
    const priya = await as((tx) => createContact(tx, scope(), { firstName: "Priya", lastName: "Shah", email: "priya@example.com" }));
    const amit = await as((tx) => createContact(tx, scope(), { firstName: "Amit", lastName: "Rao", phone: "+919822222222" }));

    await expect(as((tx) => addDocumentSigner(tx, scope(), id, client.id))).rejects.toThrow("main link");
    const priyaId = await as((tx) => addDocumentSigner(tx, scope(), id, priya.id));
    const amitId = await as((tx) => addDocumentSigner(tx, scope(), id, amit.id));
    await expect(as((tx) => addDocumentSigner(tx, scope(), id, priya.id))).rejects.toThrow("already signs");
    await as((tx) => updateDocument(tx, subAccountId, id, { countersign: true }));
    expect((await as((tx) => listDocumentSigners(tx, id))).map((s) => s.name)).toEqual(["Priya Shah", "Amit Rao"]);

    // A signer's link can't be sent before the document is out; their token isn't the client's.
    await expect(as((tx) => sendToSigner(tx, scope(), id, priyaId, { channel: "email", origin: ORIGIN }))).rejects.toThrow("client first");
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const priyaToken = tokenOf(signerLink(ORIGIN, priyaId));
    expect(verifySignerToken(priyaToken)).toBe(priyaId);
    expect(verifyDocumentToken(priyaToken)).toBeNull();
    expect(verifySignerToken(tokenOf(link))).toBeNull();
    expect(verifySignerToken(priyaToken.slice(0, -1) + (priyaToken.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(await service((tx) => getSignerDocument(tx, `${priyaToken}x`))).toBeNull();

    const { queued } = await as((tx) => sendToSigner(tx, scope(), id, amitId, { channel: "whatsapp_qr", origin: ORIGIN }));
    expect(queued).toBeTruthy();

    // The client signs first: it waits for the others.
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Ravi Client", signature: SIG }))).toBe("waiting");
    await expect(service((tx) => respondToDocument(tx, tokenOf(link), { accept: false }))).rejects.toThrow("already signed");
    const pub = (await service((tx) => getPublicDocument(tx, tokenOf(link))))!;
    expect(pub.status).toBe("viewed");
    expect(pub.signing).toMatchObject({ clientSigned: true, countersign: true, countersignedAt: null, signers: [{ name: "Priya Shah", signedAt: null }, { name: "Amit Rao", signedAt: null }] });

    // Nothing can change and nobody can be added or removed now.
    await expect(as((tx) => updateDocument(tx, subAccountId, id, { body: "Changed." }))).rejects.toThrow("Someone has signed");
    const late = await as((tx) => createContact(tx, scope(), { firstName: "Late", email: "late@example.com" }));
    await expect(as((tx) => addDocumentSigner(tx, scope(), id, late.id))).rejects.toThrow("Someone has signed");
    await expect(as((tx) => removeDocumentSigner(tx, subAccountId, id, amitId))).rejects.toThrow("Someone has signed");

    // Priya's page: the document, her name, and she can sign.
    const page = (await service((tx) => getSignerDocument(tx, priyaToken)))!;
    expect(page.signer).toMatchObject({ name: "Priya Shah", canSign: true, waitingForClient: false, signedAt: null });
    expect(page.doc.number).toBe((await as((tx) => getDocument(tx, subAccountId, id)))!.number);
    await expect(service((tx) => respondAsSigner(tx, priyaToken, { accept: true, name: "Priya Shah" }))).rejects.toThrow("signature");
    expect(await service((tx) => respondAsSigner(tx, priyaToken, { accept: true, name: "Priya Shah", signature: SIG, ip: "203.0.113.9" }))).toBe("waiting");
    await expect(service((tx) => respondAsSigner(tx, priyaToken, { accept: true, name: "Priya Shah", signature: SIG }))).rejects.toThrow("already signed");

    expect(await as((tx) => countersignDocument(tx, subAccountId, id, { name: "Arhaan S", signature: SIG }))).toBe("waiting");
    await expect(as((tx) => countersignDocument(tx, subAccountId, id, { name: "Arhaan S", signature: SIG }))).rejects.toThrow("already countersigned");

    expect(await service((tx) => respondAsSigner(tx, tokenOf(signerLink(ORIGIN, amitId)), { accept: true, name: "Amit Rao", signature: SIG }))).toBe("signed");
    const done = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(done).toMatchObject({ status: "signed", signerName: "Ravi Client", countersignerName: "Arhaan S", countersignedBy: owner });
    expect(done.respondedAt).toBeTruthy();
    const notes = (await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, client.id))).map((n) => n.body);
    expect(notes).toEqual(expect.arrayContaining([expect.stringContaining("signed by Priya Shah (Priya Shah)"), expect.stringContaining("signed: everyone has signed")]));
    const [p] = await t.admin.select().from(billingDocumentSigners).where(eq(billingDocumentSigners.id, priyaId));
    expect(p).toMatchObject({ signerName: "Priya Shah", signature: SIG, signerIp: "203.0.113.9" });
  });

  it("a signer declining declines the document; sending it again clears every signature", async () => {
    const { id } = await contract("Meera");
    const dev = await as((tx) => createContact(tx, scope(), { firstName: "Dev", email: "dev@example.com" }));
    const devId = await as((tx) => addDocumentSigner(tx, scope(), id, dev.id));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Meera", signature: SIG }))).toBe("waiting");
    expect(await service((tx) => respondAsSigner(tx, tokenOf(signerLink(ORIGIN, devId)), { accept: false, reason: "Wrong dates" }))).toBe("declined");
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!).toMatchObject({ status: "declined", declineReason: "Dev declined: Wrong dates" });
    const page = (await service((tx) => getSignerDocument(tx, tokenOf(signerLink(ORIGIN, devId)))))!;
    expect(page.signer.canSign).toBe(false);

    // Declined: the team changes it and sends it again; everyone signs afresh.
    await as((tx) => updateDocument(tx, subAccountId, id, { body: "We agree, new dates." }));
    await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const again = (await as((tx) => getDocument(tx, subAccountId, id)))!;
    expect(again).toMatchObject({ status: "sent", signature: null, signerName: null, declineReason: null });
    expect((await service((tx) => getSignerDocument(tx, tokenOf(signerLink(ORIGIN, devId)))))!.signer).toMatchObject({ canSign: true, signedAt: null });
  });

  it("with items the client picks, the others sign once the client has; turning signing off removes the signers", async () => {
    const client = await as((tx) => createContact(tx, scope(), { firstName: "Kiran", phone: "+919833333333" }));
    const id = await as((tx) =>
      createDocument(tx, scope(), {
        kind: "proposal",
        contactId: client.id,
        gstMode: "non_gst",
        requiresSignature: true,
        countersign: true,
        lines: [
          { name: "Website", qty: 1, unitPrice: 100_000, rate: 0 },
          { name: "SEO", qty: 1, unitPrice: 50_000, rate: 0, optional: true },
        ],
      }),
    );
    const sam = await as((tx) => createContact(tx, scope(), { firstName: "Sam", email: "sam@example.com" }));
    const samId = await as((tx) => addDocumentSigner(tx, scope(), id, sam.id));
    const link = await as((tx) => publishDocument(tx, subAccountId, id, ORIGIN));
    const samToken = tokenOf(signerLink(ORIGIN, samId));
    expect((await service((tx) => getSignerDocument(tx, samToken)))!.signer).toMatchObject({ canSign: true, waitingForClient: true });
    await expect(service((tx) => respondAsSigner(tx, samToken, { accept: true, name: "Sam", signature: SIG }))).rejects.toThrow("picks their items first");
    await expect(as((tx) => countersignDocument(tx, subAccountId, id, { name: "Arhaan", signature: SIG }))).rejects.toThrow("picks their items first");
    expect(await service((tx) => respondToDocument(tx, tokenOf(link), { accept: true, name: "Kiran", signature: SIG, choices: [{}, { selected: true }] }))).toBe("waiting");
    expect(await service((tx) => respondAsSigner(tx, samToken, { accept: true, name: "Sam", signature: SIG }))).toBe("waiting");
    expect(await as((tx) => countersignDocument(tx, subAccountId, id, { name: "Arhaan", signature: SIG }))).toBe("accepted");
    expect((await as((tx) => getDocument(tx, subAccountId, id)))!.total).toBe(150_000);

    // A draft with signers: turning signing off takes them (and countersigning) off.
    const draft = await as((tx) => createDocument(tx, scope(), { kind: "estimate", contactId: client.id, gstMode: "non_gst", requiresSignature: true, countersign: true, lines: [{ name: "Ads", qty: 1, unitPrice: 10_000, rate: 0 }] }));
    await as((tx) => addDocumentSigner(tx, scope(), draft, sam.id));
    await as((tx) => updateDocument(tx, subAccountId, draft, { requiresSignature: false }));
    expect(await as((tx) => listDocumentSigners(tx, draft))).toEqual([]);
    expect((await as((tx) => getDocument(tx, subAccountId, draft)))!.countersign).toBe(false);
    await expect(as((tx) => addDocumentSigner(tx, scope(), draft, sam.id))).rejects.toThrow("Turn on signing");
  });

  it("allows up to 5 signers, and only on documents that ask for a signature", async () => {
    const { id } = await contract("Neha");
    for (let i = 0; i < 5; i++) {
      const c = await as((tx) => createContact(tx, scope(), { firstName: `Signer${i}`, email: `s${i}@example.com` }));
      await as((tx) => addDocumentSigner(tx, scope(), id, c.id));
    }
    const sixth = await as((tx) => createContact(tx, scope(), { firstName: "Sixth", email: "s6@example.com" }));
    await expect(as((tx) => addDocumentSigner(tx, scope(), id, sixth.id))).rejects.toThrow("Up to 5");
    const invoice = await as((tx) => createDocument(tx, scope(), { kind: "invoice", gstMode: "non_gst", lines: [{ name: "Work", qty: 1, unitPrice: 1000, rate: 0 }] }));
    await expect(as((tx) => addDocumentSigner(tx, scope(), invoice, sixth.id))).rejects.toThrow("Turn on signing");
  });
});
