"use client";

import { formatWatchDelay, PLACEHOLDER_LEAD, ROOM_KINDS, WHATSAPP_CHANNELS } from "@asr/core/funnel-basics";
import type { FunnelSettings } from "@asr/core/funnel-settings";
import { IntentLink as Link } from "@/components/intent-link";
import { AlertTriangle, CheckCircle2, Circle, Globe, Loader2, PauseCircle, Wrench } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";
import { publishFunnelAction, saveFunnelSettingsAction, setChecklistItemAction, setPaidVslGatewayAction } from "../actions";
import type { LibraryPickKind } from "@asr/core/library-client";
import { MediaPicker } from "@/components/media-picker";
import { EventTimeField } from "../funnel-fields";
import { VSL_VIDEO_SOURCES, VslVideoHint } from "@/components/video/vsl-video-hint";

type Option = { id: string; name: string };

export function FunnelSettingsForm({
  subAccountId,
  funnelId,
  type,
  initial,
  webinar,
  canEdit,
  published,
  calendars,
  products,
  watchPageId = null,
}: {
  subAccountId: string;
  funnelId: string;
  type: string;
  /** Paid VSL: the watch page, where the "Book your call" delay is edited (its one stored value is the funnel's). */
  watchPageId?: string | null;
  initial: FunnelSettings;
  webinar: boolean;
  canEdit: boolean;
  published: boolean;
  calendars: Option[];
  products: Option[];
}) {
  const [s, setS] = useState(initial);
  const [busy, start] = useTransition();
  const router = useRouter();
  const set = <K extends keyof FunnelSettings>(k: K, v: FunnelSettings[K]) => setS((x) => ({ ...x, [k]: v }));
  const paidVsl = type === "paid_vsl_call";
  const paidCall = type === "paid_long_form_call";
  const calls = type === "long_form_call" || type === "vsl_call" || type === "cam" || paidVsl || paidCall;
  const sells = type === "paid_webinar" || type === "cam" || calls;
  const pick = (k: "calendarId" | "offerProductId", label: string, options: Option[], none: string, hint?: string) => (
    <div>
      <Label htmlFor={`fs-${k}`}>{label}</Label>
      <Select id={`fs-${k}`} value={s[k]} onChange={(e) => set(k, e.target.value)} disabled={!canEdit}>
        <option value="">{none}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
  /** `pick`: the field takes a Library file too ("Add from Library" beside the box). */
  const text = (k: keyof FunnelSettings, label: string, placeholder?: string, hint?: string, pick?: LibraryPickKind) => (
    <div>
      <Label htmlFor={`fs-${k}`}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={`fs-${k}`} className="min-w-0 flex-1" value={String(s[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} placeholder={placeholder} disabled={!canEdit} />
        {pick && canEdit ? <MediaPicker kind={pick} onPick={(url) => set(k, url as never)} /> : null}
      </div>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        // The "Book your call" delay is edited on the watch page; this save leaves it as it is.
        const { bookAfterMinutes: _delay, ...rest } = s;
        start(async () => {
          const res = await saveFunnelSettingsAction(subAccountId, funnelId, rest);
          if (!res.ok) return void toast.error(res.error);
          toast.success("Funnel settings saved.");
          router.refresh();
        });
      }}
    >
      {text("eventTitle", "Event title", "Defaults to the funnel name", "Used as {{funnel.event_title}} in pages and messages.")}
      {webinar ? (
        <>
          <EventTimeField value={s.eventStart} timezone={s.timezone} onChange={(v, tz) => setS((x) => ({ ...x, eventStart: v, timezone: tz }))} />
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="fs-duration">Length (minutes)</Label>
              <Input id="fs-duration" type="number" min={5} max={600} value={s.durationMinutes} onChange={(e) => set("durationMinutes", Number(e.target.value) || 60)} disabled={!canEdit} />
            </div>
            <div>
              <Label htmlFor="fs-room">Webinar room</Label>
              <Select id="fs-room" value={s.room} onChange={(e) => set("room", e.target.value as FunnelSettings["room"])} disabled={!canEdit || published}>
                {Object.entries(ROOM_KINDS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          {s.room !== "in_app" ? text("joinLink", s.room === "zoom" ? "Zoom link" : "Google Meet link", "https://…") : null}
          {text("replayLink", "Replay link", "https://…", s.room === "in_app" ? "Optional: our room shows the replay itself." : "Where people watch the recording.", "video")}
        </>
      ) : null}
      {text("whatsappGroupLink", "WhatsApp group link", "https://chat.whatsapp.com/…")}
      {text("hostName", "Host name", "e.g. Dr. Asha Mehta")}
      {paidVsl ? (
        <>
          {text("videoUrl", "Video link", "https://youtu.be/…", `${VSL_VIDEO_SOURCES} It plays on the watch page with no seeking or speed change.`, "video")}
          <VslVideoHint url={String(s.videoUrl ?? "")} saved={initial.videoUrl} className="-mt-3" />
          <div data-book-delay-summary>
            <p className="text-sm font-medium">&ldquo;Book your call&rdquo; button after (time watched)</p>
            <p className="mt-1 text-sm">{formatWatchDelay(initial.bookAfterMinutes)}</p>
            <p className="mt-1 text-xs text-muted">
              Set on the watch page: open it and click the video section&apos;s settings
              {watchPageId ? (
                <>
                  {" "}
                  (<Link className="underline" href={`/s/${subAccountId}/pages/${watchPageId}`}>edit the watch page</Link>)
                </>
              ) : null}
              . It&apos;s the funnel&apos;s one setting, also read and changed with MCP get/update_paid_vsl_funnel.
            </p>
          </div>
        </>
      ) : null}
      {text("offerLink", type === "paid_webinar" || type === "cam" || paidVsl || paidCall ? "Checkout link" : type === "lead_magnet" ? "Next-step link" : "Offer link", "https://…", type === "paid_webinar" || type === "cam" || paidVsl || paidCall ? "The popup sends people here after saving their details." : "The page people go to for your paid offer.")}
      {text("price", paidVsl ? "Price to watch" : paidCall ? "Price to book a call" : "Price shown", "e.g. ₹699", paidVsl || paidCall ? "The funnel's own product follows this price." : undefined)}
      {pick("offerProductId", "Product", products, "Any product", sells ? "Automations that start on payment only start for this product." : "Paying for this product moves the person's deal in this funnel's pipeline.")}
      {type === "paid_webinar" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {text("orderBumpPrice", "Order bump price", "₹199")}
          {text("upsellPrice", "VIP upgrade price", "₹999")}
        </div>
      ) : null}
      {type === "paid_webinar" ? text("upsellLink", "VIP upgrade link", "https://…", "The one-time offer on the thank-you page.") : null}
      {type === "lead_magnet" ? text("resourceLink", "Guide or video link", "https://…", "What people get after opting in.", "media") : null}
      {type === "lead_gen" ? (
        <div>
          <Label htmlFor="fs-resourceLink">Lead magnet link</Label>
          <div className="flex gap-2">
            <Input id="fs-resourceLink" className="flex-1" value={s.resourceLink} onChange={(e) => set("resourceLink", e.target.value)} placeholder="https://… (a PDF, Google Drive or video link)" disabled={!canEdit} />
            {canEdit ? <MediaPicker kind="media" onPick={(url) => set("resourceLink", url)} /> : null}
          </div>
          <p className="mt-1 text-xs text-muted">The download button on the thank-you page and the delivery email use it. Any https link works, or pick a file from the Library.</p>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" checked={s.sendResourceEmail} onChange={(e) => set("sendResourceEmail", e.target.checked)} disabled={!canEdit || published} />
            <span>
              Email the lead magnet to each new lead
              <span className="block text-xs text-muted">{published ? "Unpublish to change this." : "Changing this rebuilds the “Lead form submitted” automation (your edits to it are replaced)."}</span>
            </span>
          </label>
        </div>
      ) : null}
      {pick("calendarId", "Booking calendar", calendars, "Any calendar", calls ? "Call reminders and the booking page use this calendar." : "Booking a call on this calendar moves the person's deal to “Call booked”.")}
      <div>
        <Label htmlFor="fs-channel">Reminders on WhatsApp</Label>
        <Select id="fs-channel" value={s.whatsappChannel} onChange={(e) => set("whatsappChannel", e.target.value as FunnelSettings["whatsappChannel"])} disabled={!canEdit || published}>
          {Object.entries(WHATSAPP_CHANNELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-xs text-muted">
          {published ? "Unpublish to change the room or the WhatsApp channel." : "Changing the room or the WhatsApp channel rebuilds the funnel's automations (your edits to them are replaced)."}
        </p>
      </div>
      {canEdit ? (
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null} Save settings
          </Button>
        </div>
      ) : null}
    </form>
  );
}

type Item = { key: string; label: string; detail?: string; done: boolean; manual: boolean; todo?: boolean };

export function Checklist({ subAccountId, funnelId, items, canEdit }: { subAccountId: string; funnelId: string; items: Item[]; canEdit: boolean }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  const done = items.filter((i) => i.done).length;
  return (
    <div>
      <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
        <div className="h-full rounded-full bg-success transition-all" style={{ width: `${Math.round((done / Math.max(1, items.length)) * 100)}%` }} />
      </div>
      <p className="mb-3 text-xs text-muted">
        {done} of {items.length} done
      </p>
      <ul className="space-y-2.5">
        {items.map((i) => (
          <li key={i.key} className="flex gap-2.5">
            <button
              type="button"
              disabled={!i.manual || !canEdit || busy}
              onClick={() =>
                start(async () => {
                  const res = await setChecklistItemAction(subAccountId, funnelId, i.key, !i.done);
                  if (!res.ok) toast.error(res.error);
                  router.refresh();
                })
              }
              aria-label={i.manual ? (i.done ? `Mark "${i.label}" as not done` : `Mark "${i.label}" as done`) : undefined}
              className={cn("mt-0.5 shrink-0", i.manual && canEdit ? "cursor-pointer" : "cursor-default")}
            >
              {i.todo ? <Wrench className="size-4 text-warning" /> : i.done ? <CheckCircle2 className="size-4 text-success" /> : <Circle className="size-4 text-subtle" />}
            </button>
            <span className="min-w-0">
              <span className={cn("block text-sm", i.done ? "text-muted line-through decoration-subtle" : "text-ink")}>
                {i.label}
                {i.todo ? <span className="ml-1.5 text-xs font-medium text-warning">To do in the template</span> : null}
              </span>
              {i.detail ? <span className="block text-xs text-muted">{i.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PublishButton({ subAccountId, funnelId, published }: { subAccountId: string; funnelId: string; published: boolean }) {
  const [busy, start] = useTransition();
  const [placeholders, setPlaceholders] = useState<string | null>(null);
  const router = useRouter();
  const run = (on: boolean, allowPlaceholders = false) =>
    start(async () => {
      const res = await publishFunnelAction(subAccountId, funnelId, on, allowPlaceholders);
      if (!res.ok) {
        if (res.error.startsWith(PLACEHOLDER_LEAD)) return void setPlaceholders(res.error);
        return void toast.error(res.error);
      }
      setPlaceholders(null);
      toast.success(on ? "Your funnel is live: pages published, form and automations on." : "Funnel unpublished: pages offline, automations paused.");
      if (res.data) toast.warning(res.data, { duration: 15_000 });
      router.refresh();
    });
  return (
    <>
      {published ? (
        <Button variant="secondary" onClick={() => run(false)} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <PauseCircle />} Unpublish
        </Button>
      ) : (
        <Button onClick={() => run(true)} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Globe />} Publish funnel
        </Button>
      )}
      <Dialog
        open={placeholders !== null}
        onOpenChange={(o) => !o && setPlaceholders(null)}
        title="Finish the placeholder text first"
        description="Visitors would see it on the live pages. Messages that still have it are skipped, never sent."
      >
        <ul className="space-y-1.5 text-sm">
          {(placeholders ?? "")
            .replace(PLACEHOLDER_LEAD, "")
            .replace(/\.$/, "")
            .split("; ")
            .filter(Boolean)
            .map((line) => (
              <li key={line} className="flex gap-2 rounded-md border border-line bg-surface-muted px-3 py-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
                <span className="min-w-0 break-words">{line.trim()}</span>
              </li>
            ))}
        </ul>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="danger" onClick={() => run(true, true)} disabled={busy}>
            Publish anyway
          </Button>
          <Button onClick={() => setPlaceholders(null)}>I&apos;ll edit them first</Button>
        </div>
      </Dialog>
    </>
  );
}

/** Paid VSL: which payment gateway the funnel's checkout uses. Only connected ones can be picked. */
export function GatewayPicker({ subAccountId, funnelId, provider, gateways, canEdit }: { subAccountId: string; funnelId: string; provider: string; gateways: { key: string; name: string; connected: boolean }[]; canEdit: boolean }) {
  const [value, setValue] = useState(provider);
  const [busy, start] = useTransition();
  const router = useRouter();
  const current = gateways.find((g) => g.key === value);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const res = await setPaidVslGatewayAction(subAccountId, funnelId, value as Parameters<typeof setPaidVslGatewayAction>[2]);
          if (!res.ok) return void toast.error(res.error);
          toast.success("Payment gateway saved.");
          router.refresh();
        });
      }}
    >
      <div>
        <Label htmlFor="fs-gateway">Payment gateway</Label>
        <Select id="fs-gateway" value={value} onChange={(e) => setValue(e.target.value)} disabled={!canEdit}>
          {gateways.map((g) => (
            <option key={g.key} value={g.key} disabled={!g.connected && g.key !== provider}>
              {g.name}
              {g.connected ? "" : " (not connected)"}
            </option>
          ))}
        </Select>
        <p className="mt-1 text-xs text-muted">
          {current?.connected ? "Buyers pay into your own account on this gateway." : "Not connected yet: the checkout won't take payments until you connect a gateway in Payments → Connect."}
        </p>
      </div>
      {canEdit ? (
        <Button type="submit" disabled={busy || value === provider}>
          {busy ? <Loader2 className="animate-spin" /> : null} Save gateway
        </Button>
      ) : null}
    </form>
  );
}
