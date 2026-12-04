import { canManageQrNumber, QR_NUMBER_LIMIT, whatsappQrConfigured, type QrNumber } from "@asr/core";
import { Star } from "lucide-react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, CardBody, CardHeader, Label, Select } from "@/components/ui";
import { setDefaultWhatsAppQrAction, setWhatsAppQrOwnerAction, unlinkWhatsAppQrAction } from "../actions";
import { NewWhatsAppQr, WhatsAppQrLink } from "./whatsapp-qr";

const STATUS: Record<QrNumber["status"], { label: string; tone: "success" | "warning" | "neutral" | "danger" }> = {
  connected: { label: "Linked", tone: "success" },
  connecting: { label: "Connecting", tone: "warning" },
  qr: { label: "Waiting for scan", tone: "warning" },
  disconnected: { label: "Not linked", tone: "danger" },
};

/**
 * WhatsApp (QR) numbers (docs/CONVERSATIONS.md "WhatsApp (QR) numbers"): everyone links their own; admins link and
 * unlink anyone's, give numbers to team members and choose the default (the star).
 */
export function QrNumbersCard({
  subAccountId,
  numbers,
  me,
  people,
}: {
  subAccountId: string;
  numbers: QrNumber[];
  me: { userId: string; admin: boolean };
  people: { userId: string; name: string }[];
}) {
  const configured = whatsappQrConfigured();
  const hasOwn = numbers.some((n) => n.ownerUserId === me.userId);
  const full = numbers.length >= QR_NUMBER_LIMIT;
  const taken = new Set(numbers.map((n) => n.ownerUserId).filter(Boolean));
  const free = people.filter((p) => !taken.has(p.userId) && p.userId !== me.userId);
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="WhatsApp (QR)"
        description="Link normal WhatsApp or WhatsApp Business apps by scanning a QR code, like WhatsApp Web. Each team member can link their own number; replies come back to the same conversation. No Meta account or per-message fees."
        actions={numbers.length ? <Badge tone="neutral">{numbers.length} of {QR_NUMBER_LIMIT}</Badge> : null}
      />
      <CardBody className="space-y-4 text-sm">
        {!configured ? <p className="text-muted">Not available yet: the WhatsApp worker server isn&apos;t set up for this app.</p> : null}
        {numbers.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {numbers.map((n) => {
              const mine = canManageQrNumber(n, me);
              const s = STATUS[n.status];
              return (
                <li key={n.id} className="space-y-2 p-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {me.admin && !n.isDefault ? (
                      <ActionForm action={setDefaultWhatsAppQrAction.bind(null, subAccountId, n.id)}>
                        <button type="submit" title="Make this the default number" aria-label="Make this the default number" className="text-muted hover:text-amber-500">
                          <Star className="size-4" />
                        </button>
                      </ActionForm>
                    ) : (
                      <span title={n.isDefault ? "Default number" : undefined} className={n.isDefault ? "text-amber-500" : "invisible"}>
                        <Star className="size-4" fill={n.isDefault ? "currentColor" : "none"} aria-label={n.isDefault ? "Default number" : undefined} />
                      </span>
                    )}
                    <span className="font-medium text-ink">{n.ownerName ?? "Shared line"}</span>
                    <span className="text-muted">{n.phone ?? "Not linked yet"}</span>
                    <Badge tone={n.status === "connected" && n.lastError ? "warning" : s.tone}>{n.status === "connected" && n.lastError ? "Reconnecting" : s.label}</Badge>
                    {n.isDefault ? <Badge tone="neutral">Default</Badge> : null}
                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      {me.admin ? (
                        <FormDialog trigger="Owner" triggerVariant="ghost" title="Whose number is this?" description="Replies to this number are assigned to its owner, and messages to their contacts go from it." action={setWhatsAppQrOwnerAction.bind(null, subAccountId, n.id)} submitLabel="Save">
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
                        <ActionForm action={unlinkWhatsAppQrAction.bind(null, subAccountId, n.id)}>
                          <SubmitButton variant="ghost" size="sm" className="text-danger">{n.status === "connected" ? "Unlink" : "Remove"}</SubmitButton>
                        </ActionForm>
                      ) : null}
                    </div>
                  </div>
                  {n.lastError ? <p className={n.status === "connected" ? "text-warning" : "text-danger"}>{n.lastError}</p> : null}
                  {configured && mine && n.status !== "connected" ? (
                    <WhatsAppQrLink subAccountId={subAccountId} target={{ channelId: n.id }} label={n.phone ? "Reconnect" : "Scan QR"} variant="secondary" />
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted">No numbers linked yet.</p>
        )}
        {configured && !full ? <NewWhatsAppQr subAccountId={subAccountId} people={free} canPickOwner={me.admin} hasOwn={hasOwn} /> : null}
        {full ? <p className="text-muted">This account has linked {QR_NUMBER_LIMIT} numbers, the most for now. Each linked number keeps a WhatsApp session open on the server; more need a bigger server, so ask your agency.</p> : null}
        <div className="space-y-1 text-xs text-muted">
          <p>
            Messages go from the number the conversation is on, then the contact owner&apos;s, then yours, then the default (the star). Booking messages go from the booked team member&apos;s number. If a number is down, the default sends instead. Keep each phone online at least every couple of weeks, or WhatsApp unlinks it.
          </p>
          <p>Unofficial: WhatsApp may restrict numbers that send bulk or unsolicited messages. Use it for replies and messages people expect.</p>
        </div>
      </CardBody>
    </Card>
  );
}
