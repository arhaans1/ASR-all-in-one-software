import { canManageQrNumber, flag, formatPhone, phoneCountry, QR_NUMBER_LIMIT, WA_GROUPS_PER_NUMBER, whatsappQrConfigured, type CountryCode, type QrNumber } from "@asr/core";
import { MessageCircle, QrCode, ScanLine, Smartphone, Star } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, cn, Label, Select } from "@/components/ui";
import { zoneTime } from "@/lib/zone-time";
import { setDefaultWhatsAppQrAction, setWhatsAppQrCreateContactsAction, setWhatsAppQrOwnerAction, unlinkWhatsAppQrAction } from "../actions";
import { WhatsAppGroupsButton } from "./whatsapp-groups";
import { ConnectWhatsAppQr } from "./whatsapp-qr";

type Tone = "success" | "warning" | "neutral" | "danger";

/** The pill for a number: Connected, Reconnecting (linked but the last send or check failed), Waiting for scan… */
function statusOf(n: QrNumber): { label: string; tone: Tone } {
  if (n.status === "connected") return n.lastError ? { label: "Reconnecting", tone: "warning" } : { label: "Connected", tone: "success" };
  if (n.status === "qr") return { label: "Waiting for scan", tone: "warning" };
  if (n.status === "connecting") return { label: "Connecting", tone: "warning" };
  return { label: n.phone ? "Disconnected" : "Not linked", tone: "danger" };
}

const DOT: Record<Tone, string> = { success: "bg-success", warning: "bg-warning", danger: "bg-danger", neutral: "bg-muted" };

/**
 * WhatsApp (QR) numbers (docs/CONVERSATIONS.md "WhatsApp (QR) numbers"): everyone links their own; admins link and
 * unlink anyone's, give numbers to team members and choose the default (the star). Linking is a three-step window:
 * country, QR, connected (./whatsapp-qr.tsx).
 */
export function QrNumbersCard({
  subAccountId,
  numbers,
  me,
  people,
  timeZone,
  defaultCountry,
}: {
  subAccountId: string;
  numbers: QrNumber[];
  me: { userId: string; admin: boolean };
  people: { userId: string; name: string }[];
  timeZone: string | null;
  defaultCountry: CountryCode;
}) {
  const configured = whatsappQrConfigured();
  const hasOwn = numbers.some((n) => n.ownerUserId === me.userId);
  const full = numbers.length >= QR_NUMBER_LIMIT;
  const taken = new Set(numbers.map((n) => n.ownerUserId).filter(Boolean));
  const free = people.filter((p) => !taken.has(p.userId) && p.userId !== me.userId);
  const canAdd = configured && !full && (me.admin || !hasOwn);
  const connected = numbers.filter((n) => n.status === "connected" && !n.lastError).length;
  const sent = numbers.reduce((sum, n) => sum + n.sent30d, 0);
  const tiles = [
    { label: "WhatsApp numbers", value: `${numbers.length}`, hint: `of ${QR_NUMBER_LIMIT}` },
    { label: "Connected", value: `${connected}`, tone: connected ? "text-success" : undefined },
    { label: "Need connecting", value: `${numbers.length - connected}`, tone: numbers.length - connected ? "text-warning" : undefined },
    { label: "Messages sent", value: sent.toLocaleString("en-IN"), hint: "last 30 days" },
  ];
  const connect = (label: string, variant: "primary" | "secondary" = "primary") => (
    <ConnectWhatsAppQr subAccountId={subAccountId} defaultCountry={defaultCountry} people={free} canPickOwner={me.admin} hasOwn={hasOwn} label={label} variant={variant} />
  );

  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="WhatsApp (QR)"
        description="Link WhatsApp or WhatsApp Business apps by scanning a QR code, like WhatsApp Web. Each team member can link their own number. No Meta account or per-message fees."
        actions={
          canAdd && numbers.length ? connect(me.admin ? "Connect a number" : "Connect my WhatsApp") : null
        }
      />
      <CardBody className="space-y-4 text-sm">
        {!configured ? <p className="rounded-lg bg-surface-muted p-3 text-muted">Not available yet: the WhatsApp worker server isn&apos;t set up for this app.</p> : null}

        {numbers.length ? (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {tiles.map((t) => (
              <div key={t.label} className="rounded-xl border border-line bg-surface-muted/40 px-3 py-2.5">
                <dt className="text-xs text-muted">{t.label}</dt>
                <dd className={cn("mt-0.5 text-xl font-semibold text-ink tabular-nums", t.tone)}>
                  {t.value}
                  {t.hint ? <span className="ml-1 text-xs font-normal text-muted">{t.hint}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}

        {numbers.length ? (
          <ul className="grid gap-3 md:grid-cols-2">
            {numbers.map((n) => {
              const mine = canManageQrNumber(n, me);
              const s = statusOf(n);
              const country = phoneCountry(n.phone) ?? n.country;
              const name = n.ownerName ?? "Shared line";
              const since =
                n.status === "connected" && !n.lastError && n.connectedAt
                  ? `Connected ${zoneTime(n.connectedAt, timeZone)}`
                  : n.downSince
                    ? `Down since ${zoneTime(n.downSince, timeZone)}`
                    : `Added ${zoneTime(n.createdAt, timeZone, { dateStyle: "medium" })}`;
              return (
                <li key={n.id} className={cn("flex flex-col gap-3 rounded-xl border bg-surface p-4", n.isDefault ? "border-brand/40 ring-1 ring-brand/15" : "border-line")}>
                  <div className="flex items-start gap-3">
                    <span className={cn("relative grid size-10 shrink-0 place-items-center rounded-full", n.status === "connected" ? "bg-success/10 text-success" : "bg-surface-muted text-muted")}>
                      <MessageCircle className="size-5" />
                      <span className={cn("absolute -right-0.5 -bottom-0.5 size-3 rounded-full ring-2 ring-surface", DOT[s.tone])} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 font-medium text-ink">
                        {n.phone ? (
                          <span className="tabular-nums">
                            {country ? <span aria-hidden className="mr-1">{flag(country)}</span> : null}
                            {formatPhone(n.phone.startsWith("+") ? n.phone : `+${n.phone.replace(/\D/g, "")}`)}
                          </span>
                        ) : (
                          <span className="text-muted">{country ? `${flag(country)} ` : ""}Not linked yet</span>
                        )}
                      </p>
                      <p className="truncate text-xs text-muted">
                        {name} · {since}
                      </p>
                      <p className="text-xs text-muted">{n.sent30d.toLocaleString("en-IN")} sent in the last 30 days</p>
                    </div>
                    {me.admin && !n.isDefault ? (
                      <ActionForm action={setDefaultWhatsAppQrAction.bind(null, subAccountId, n.id)}>
                        <button type="submit" title="Make this the default number" aria-label="Make this the default number" className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-amber-500">
                          <Star className="size-4" />
                        </button>
                      </ActionForm>
                    ) : n.isDefault ? (
                      <span title="Default number" className="p-1 text-amber-500">
                        <Star className="size-4" fill="currentColor" aria-label="Default number" />
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={s.tone}>
                      <span className={cn("size-1.5 rounded-full", DOT[s.tone])} />
                      {s.label}
                    </Badge>
                    {n.isDefault ? <Badge tone="brand">Default</Badge> : null}
                  </div>

                  {n.lastError ? <p className={cn("text-xs", n.status === "connected" ? "text-warning" : "text-danger")}>{n.lastError}</p> : null}

                  <div className="flex items-start gap-3 rounded-lg bg-surface-muted/60 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-ink">Create contacts from unknown numbers</p>
                      <p className="mt-0.5 text-xs text-muted">
                        <span className="font-medium">{n.createContacts ? "On: new senders become contacts." : "Off: existing CRM contacts only."}</span>{" "}
                        {n.createContacts ? "Anyone who writes to this number appears in Conversations." : "Messages from anyone else aren't saved here; they stay on the phone."}
                      </p>
                    </div>
                    {mine ? (
                      <ActionForm action={setWhatsAppQrCreateContactsAction.bind(null, subAccountId, n.id, !n.createContacts)}>
                        <SubmitButton variant="secondary" size="sm" aria-label={`Turn ${n.createContacts ? "off" : "on"} creating contacts from unknown numbers`}>
                          {n.createContacts ? "Turn off" : "Turn on"}
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </div>

                  {mine || me.admin ? (
                    <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-3">
                      {configured && mine && n.status !== "connected" ? (
                        <ConnectWhatsAppQr
                          subAccountId={subAccountId}
                          number={{ id: n.id, country: n.country, name: n.phone ? formatPhone(n.phone) : name }}
                          defaultCountry={defaultCountry}
                          canSetCountry={me.admin}
                          label={n.phone ? "Reconnect" : "Scan QR"}
                          variant={n.phone ? "primary" : "secondary"}
                        />
                      ) : null}
                      {configured && mine && n.status === "connected" ? (
                        <WhatsAppGroupsButton
                          subAccountId={subAccountId}
                          channelId={n.id}
                          numberName={n.phone ? formatPhone(n.phone.startsWith("+") ? n.phone : `+${n.phone.replace(/\D/g, "")}`) : name}
                          limit={WA_GROUPS_PER_NUMBER}
                        />
                      ) : null}
                      {me.admin ? (
                        <FormDialog
                          trigger="Owner"
                          triggerVariant="ghost"
                          triggerSize="sm"
                          title="Whose number is this?"
                          description="Replies to this number are assigned to its owner, and messages to their contacts go from it."
                          action={setWhatsAppQrOwnerAction.bind(null, subAccountId, n.id)}
                          submitLabel="Save"
                        >
                          <div className="space-y-1">
                            <Label htmlFor={`owner-${n.id}`}>Owner</Label>
                            <Select id={`owner-${n.id}`} name="owner" defaultValue={n.ownerUserId ?? ""}>
                              <option value="">The account (shared line)</option>
                              {people.map((p) => (
                                <option key={p.userId} value={p.userId} disabled={taken.has(p.userId) && p.userId !== n.ownerUserId}>
                                  {p.name}
                                </option>
                              ))}
                            </Select>
                          </div>
                        </FormDialog>
                      ) : null}
                      {mine ? (
                        <ConfirmDialog
                          trigger={n.status === "connected" ? "Disconnect" : "Remove"}
                          triggerClassName="ml-auto text-danger"
                          title={n.status === "connected" ? "Disconnect this number?" : "Remove this number?"}
                          description={
                            n.status === "connected"
                              ? "It's unlinked from WhatsApp and removed here. Its conversations stay; messages go from the other numbers. You can connect it again by scanning a new QR."
                              : "It's removed from this account. You can add it again later."
                          }
                          action={unlinkWhatsAppQrAction.bind(null, subAccountId, n.id)}
                          confirmLabel={n.status === "connected" ? "Disconnect" : "Remove"}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="rounded-xl border border-dashed border-line p-6 text-center">
            <span className="mx-auto mb-3 grid size-12 place-items-center rounded-full bg-success/10 text-success">
              <MessageCircle className="size-6" />
            </span>
            <p className="font-medium text-ink">Connect your first WhatsApp number</p>
            <ol className="mx-auto mt-3 grid max-w-lg gap-2 text-left text-xs text-muted sm:grid-cols-3">
              <li className="flex items-center gap-2 rounded-lg bg-surface-muted p-2">
                <Smartphone className="size-4 shrink-0" /> Pick the number&apos;s country
              </li>
              <li className="flex items-center gap-2 rounded-lg bg-surface-muted p-2">
                <ScanLine className="size-4 shrink-0" /> Scan the QR in WhatsApp
              </li>
              <li className="flex items-center gap-2 rounded-lg bg-surface-muted p-2">
                <QrCode className="size-4 shrink-0" /> Start messaging
              </li>
            </ol>
            {canAdd ? <div className="mt-4 flex justify-center">{connect(me.admin ? "Connect a number" : "Connect my WhatsApp")}</div> : null}
          </div>
        )}

        {full ? (
          <p className="text-muted">
            This account has linked {QR_NUMBER_LIMIT} numbers, the most for now. Each linked number keeps a WhatsApp session open on the server; more need a bigger server, so ask your agency.
          </p>
        ) : null}
        <div className="space-y-1 text-xs text-muted">
          <p>
            Messages go from the number the conversation is on, then the contact owner&apos;s, then yours, then the default (the star). Booking messages go from the booked team member&apos;s number. If a number is down, the
            default sends instead. Keep each phone online at least every couple of weeks, or WhatsApp unlinks it.
          </p>
          <p>
            Groups: on a linked number, choose Groups to turn the WhatsApp groups it&apos;s in into contacts (tagged &quot;wa group&quot;). Messages and automations to a group go from that number,
            and what members write comes into the group&apos;s conversation.
          </p>
          <p>Unofficial: WhatsApp may restrict numbers that send bulk or unsolicited messages. Use it for replies and messages people expect.</p>
        </div>
      </CardBody>
    </Card>
  );
}
