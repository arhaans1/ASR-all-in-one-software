"use client";

import { FUNNEL_KINDS, parseWatchDelay, ROOM_KINDS, WHATSAPP_CHANNELS, type FunnelKind } from "@asr/core/funnel-basics";
import { Check, Loader2, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button, Input, Label, Select } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";
import { createFunnelAction } from "./actions";
import { EventTimeField } from "./funnel-fields";
import { LibraryPicker } from "@/components/library-picker";
import { VSL_VIDEO_SOURCES, VslVideoHint } from "@/components/video/vsl-video-hint";

/** "Create funnel": pick a type, name it, and set the basics. Everything is created as a draft. */
export function CreateFunnel({ subAccountId, available, scaffolds = [], defaultStart }: { subAccountId: string; available: FunnelKind[]; scaffolds?: FunnelKind[]; defaultStart: string }) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<FunnelKind>("free_webinar");
  const [name, setName] = useState("");
  const [eventStart, setEventStart] = useState(defaultStart);
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [room, setRoom] = useState<keyof typeof ROOM_KINDS>("in_app");
  const [channel, setChannel] = useState<keyof typeof WHATSAPP_CHANNELS>("qr");
  const [price, setPrice] = useState("₹99");
  const [callPrice, setCallPrice] = useState("₹499");
  const [videoUrl, setVideoUrl] = useState("");
  const [bookAfter, setBookAfter] = useState("10");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const router = useRouter();
  const webinar = type === "free_webinar" || type === "paid_webinar";
  const paidVsl = type === "paid_vsl_call";
  const paidCall = type === "paid_long_form_call";

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus /> Create funnel
      </Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)} title="Create a funnel" description="Pick a type. Its pages, form, automations, pipeline and checklist are created as drafts: nothing sends until you publish." wide>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            const bookAfterMinutes = parseWatchDelay(bookAfter);
            if (paidVsl && bookAfterMinutes === null) return void setError("Book button delay: use minutes (10 or 0.5) or m:ss (1:30), up to 600 minutes.");
            start(async () => {
              const res = await createFunnelAction(subAccountId, { type, name, settings: paidVsl ? { timezone, whatsappChannel: channel, price, videoUrl, bookAfterMinutes: bookAfterMinutes ?? 10 } : paidCall ? { timezone, whatsappChannel: channel, price: callPrice } : { eventStart, timezone, room, whatsappChannel: channel } });
              if (!res.ok) return void setError(res.error);
              router.push(`/s/${subAccountId}/funnels/${res.data}`);
            });
          }}
        >
          <div role="radiogroup" aria-label="Funnel type" className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(FUNNEL_KINDS) as FunnelKind[]).map((k) => {
              const ready = available.includes(k);
              const on = type === k;
              return (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={!ready}
                  onClick={() => setType(k)}
                  className={cn(
                    "relative rounded-xl border p-3 text-left transition",
                    on ? "border-brand bg-brand-soft ring-1 ring-brand" : "border-line hover:border-line-strong",
                    !ready && "cursor-not-allowed opacity-55",
                  )}
                >
                  <span className="flex items-center justify-between gap-2 text-sm font-semibold text-ink">
                    {FUNNEL_KINDS[k].label}
                    {on ? <Check className="size-4 text-brand" /> : !ready ? <span className="text-[11px] font-medium text-muted">Coming next</span> : scaffolds.includes(k) ? <span className="text-[11px] font-medium text-warning">Starter</span> : null}
                  </span>
                  <span className="mt-1 block text-xs text-muted">{FUNNEL_KINDS[k].description}</span>
                </button>
              );
            })}
          </div>
          <div>
            <Label htmlFor="funnel-name">Funnel name</Label>
            <Input id="funnel-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="e.g. March masterclass" />
          </div>
          {webinar ? (
            <>
              <EventTimeField value={eventStart} timezone={timezone} onChange={(v, tz) => (setEventStart(v), setTimezone(tz))} />
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="room">Webinar room</Label>
                  <Select id="room" value={room} onChange={(e) => setRoom(e.target.value as keyof typeof ROOM_KINDS)}>
                    {Object.entries(ROOM_KINDS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="channel">Reminders on WhatsApp</Label>
                  <Select id="channel" value={channel} onChange={(e) => setChannel(e.target.value as keyof typeof WHATSAPP_CHANNELS)}>
                    {Object.entries(WHATSAPP_CHANNELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <p className="text-xs text-muted">Email reminders go out too. You can change all of this later in the funnel&apos;s settings.</p>
            </>
          ) : null}
          {paidVsl ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="pvsl-price">Price to watch</Label>
                  <Input id="pvsl-price" value={price} onChange={(e) => setPrice(e.target.value)} required maxLength={40} placeholder="₹99" />
                </div>
                <div>
                  <Label htmlFor="pvsl-minutes">&ldquo;Book your call&rdquo; button after (minutes, or m:ss)</Label>
                  <Input id="pvsl-minutes" inputMode="decimal" value={bookAfter} onChange={(e) => setBookAfter(e.target.value)} placeholder="10, 0.5 or 1:30" required />
                </div>
              </div>
              <div>
                <Label htmlFor="pvsl-video">Video link</Label>
                <div className="flex items-center gap-2">
                  <Input id="pvsl-video" type="url" className="min-w-0 flex-1" value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} maxLength={1000} placeholder="https://youtu.be/…" />
                  <LibraryPicker kind="video" subAccountId={subAccountId} onPick={(f) => setVideoUrl(f.url)} />
                </div>
                <p className="mt-1 text-xs text-muted">{VSL_VIDEO_SOURCES}</p>
                <VslVideoHint url={videoUrl} />
              </div>
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-ink">
                Buyers pay into your own payment gateway: connect one (Razorpay, PayU, Cashfree, Instamojo or Stripe; PayPal can&apos;t take ₹) in Payments → Connect before going live. The funnel uses the one connected; you can change it in the funnel&apos;s settings.
              </p>
              <div>
                <Label htmlFor="pvsl-channel">Reminders on WhatsApp</Label>
                <Select id="pvsl-channel" value={channel} onChange={(e) => setChannel(e.target.value as keyof typeof WHATSAPP_CHANNELS)}>
                  {Object.entries(WHATSAPP_CHANNELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
              </div>
              <p className="text-xs text-muted">The funnel makes the product at this price (on sale once you publish). Only people who paid can play the video: no skipping or speed change, and it pauses when they leave the tab. You can change all of this later in the funnel&apos;s settings.</p>
            </>
          ) : null}
          {paidCall ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="plf-price">Price to book a call</Label>
                  <Input id="plf-price" value={callPrice} onChange={(e) => setCallPrice(e.target.value)} required maxLength={40} placeholder="₹499" />
                </div>
                <div>
                  <Label htmlFor="plf-channel">Reminders on WhatsApp</Label>
                  <Select id="plf-channel" value={channel} onChange={(e) => setChannel(e.target.value as keyof typeof WHATSAPP_CHANNELS)}>
                    {Object.entries(WHATSAPP_CHANNELS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-ink">
                Qualified applicants pay this before they can pick a time, into your own payment gateway: connect one (Razorpay, PayU, Cashfree, Instamojo or Stripe; PayPal can&apos;t take ₹) in Payments → Connect before going live. The funnel makes the product at this price (on sale once you publish).
              </p>
            </>
          ) : null}
          {scaffolds.includes(type) ? (
            <p className="rounded-lg bg-warning/10 p-3 text-xs text-ink">This is a starter template: the pages, form, automations and pipeline are set up, and the parts still to build are marked &ldquo;to do&rdquo; in its checklist.</p>
          ) : null}
          {error ? (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !available.includes(type)}>
              {busy ? <Loader2 className="animate-spin" /> : null} {busy ? "Creating…" : "Create funnel"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
