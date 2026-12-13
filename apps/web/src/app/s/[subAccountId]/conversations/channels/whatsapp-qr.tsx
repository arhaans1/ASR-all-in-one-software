"use client";

import { countryOptions, flag, formatPhone, getCountryCallingCode, isCountryCode, phoneCountry, type CountryCode } from "@asr/core/phone";
import { Check, CheckCircle2, ChevronLeft, QrCode, RefreshCw, Smartphone } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Button, cn, Label, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { linkWhatsAppQrAction, whatsAppQrStatusAction, type QrView } from "../actions";

type Target = { channelId: string } | { owner: string };
type Step = "country" | "scan" | "done";
const STEPS: { key: Step; label: string }[] = [
  { key: "country", label: "Country" },
  { key: "scan", label: "Scan QR" },
  { key: "done", label: "Connected" },
];

/**
 * "Connect a number" (or Reconnect): a three-step window like WhatsApp Web's linking, with the country first.
 * 1. The number's country (and, for admins adding a number, whose it is). 2. The QR to scan, refreshed by the worker
 * and polled every 3 s. 3. The number that linked. `number`: an existing line to reconnect; without it a new line.
 */
export function ConnectWhatsAppQr({
  subAccountId,
  number,
  defaultCountry,
  people = [],
  canPickOwner = false,
  hasOwn = false,
  canSetCountry = true,
  label,
  variant = "primary",
}: {
  subAccountId: string;
  number?: { id: string; country: CountryCode | null; name: string };
  defaultCountry: CountryCode;
  people?: { userId: string; name: string }[];
  canPickOwner?: boolean;
  hasOwn?: boolean;
  /** Only admins change an existing line's country (RLS); others reconnect it as it is. */
  canSetCountry?: boolean;
  label: string;
  variant?: "primary" | "secondary";
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      wide
      title={number ? `Reconnect ${number.name}` : "Connect a WhatsApp number"}
      description="Link a WhatsApp or WhatsApp Business app, like WhatsApp Web. Your phone stays the main device."
      trigger={
        <Button variant={variant} size="sm">
          <QrCode /> {label}
        </Button>
      }
    >
      {/* Mounted only while open: closing stops the polling and starts fresh next time. */}
      {open ? (
        <Wizard
          subAccountId={subAccountId}
          number={number}
          defaultCountry={number?.country ?? defaultCountry}
          people={people}
          canPickOwner={canPickOwner}
          hasOwn={hasOwn}
          skipCountry={!!number && (!!number.country || !canSetCountry)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Dialog>
  );
}

function Wizard({
  subAccountId,
  number,
  defaultCountry,
  people,
  canPickOwner,
  hasOwn,
  skipCountry,
  onClose,
}: {
  subAccountId: string;
  number?: { id: string; country: CountryCode | null; name: string };
  defaultCountry: CountryCode;
  people: { userId: string; name: string }[];
  canPickOwner: boolean;
  hasOwn: boolean;
  skipCountry: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [step, setStep] = useState<Step>(skipCountry ? "scan" : "country");
  const [country, setCountry] = useState<CountryCode>(defaultCountry);
  // The default is the account's country (from its time zone). The person's location (the hosting's header) only
  // adds a note when it differs, so someone travelling or on a VPN isn't switched to the wrong country.
  const [located, setLocated] = useState<CountryCode | null>(null);
  useEffect(() => {
    if (number) return;
    let off = false;
    fetch("/api/geo")
      .then((r) => r.json())
      .then((j: { country?: string }) => {
        if (!off && isCountryCode(j.country)) setLocated(j.country);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [number]);
  const [owner, setOwner] = useState(hasOwn ? "shared" : "me");
  const [channelId, setChannelId] = useState<string | null>(number?.id ?? null);
  const [view, setView] = useState<QrView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [pending, start] = useTransition();
  const polls = useRef(0);
  const options = useMemo(() => countryOptions(), []);
  const waiting = view?.status === "qr" || view?.status === "connecting";

  const begin = () =>
    start(async () => {
      setError(null);
      setExpired(false);
      polls.current = 0;
      const target: Target = channelId ? { channelId } : { owner };
      const r = await linkWhatsAppQrAction(subAccountId, target, skipCountry ? undefined : country);
      if ("error" in r) return setError(r.error);
      setChannelId(r.data.channelId);
      setView(r.data);
      setStep(r.data.status === "connected" ? "done" : "scan");
      if (r.data.status === "connected") router.refresh();
    });

  // Reconnect with a known country: straight to the QR.
  const started = useRef(false);
  useEffect(() => {
    if (skipCountry && !started.current) {
      started.current = true;
      begin();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, []);

  useEffect(() => {
    if (step !== "scan" || !waiting || !channelId) return;
    const t = setTimeout(async () => {
      polls.current += 1;
      if (polls.current > 60) {
        setView(null); // ~3 minutes: stop; "Get a new code" asks the worker again
        setExpired(true);
        return;
      }
      const r = await whatsAppQrStatusAction(subAccountId, channelId);
      if ("error" in r) return setError(r.error);
      setView(r.data);
      if (r.data.status === "connected") {
        setStep("done");
        router.refresh();
      }
    }, 3000);
    return () => clearTimeout(t);
  }, [view, waiting, step, subAccountId, channelId, router]);

  const dial = `+${getCountryCallingCode(country)}`;
  const linkedCountry = phoneCountry(view?.phone);

  return (
    <div className="space-y-5 text-sm">
      <Stepper step={step} />

      {step === "country" ? (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="qr-country">Which country is this WhatsApp number from?</Label>
            <div className="flex items-center gap-2">
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-muted text-lg">
                {flag(country)}
              </span>
              <Select
                id="qr-country"
                value={country}
                onChange={(e) => {
                  if (!isCountryCode(e.target.value)) return;
                  setCountry(e.target.value);
                }}
              >
                {options.map((o) => (
                  <option key={o.code} value={o.code}>
                    {countryName(o.label)} ({o.dial})
                  </option>
                ))}
              </Select>
            </div>
            {located && located !== country ? (
              <p className="text-xs text-warning">
                You seem to be in {flag(located)} {countryName(options.find((o) => o.code === located)?.label ?? located)}. The number&apos;s country is set from this account&apos;s time zone.{" "}
                <button type="button" className="font-medium underline underline-offset-2" onClick={() => setCountry(located)}>
                  Use {countryName(options.find((o) => o.code === located)?.label ?? located)}
                </button>
              </p>
            ) : (
              <p className="text-xs text-muted">Set from this account&apos;s time zone. Change it if the number is from somewhere else.</p>
            )}
            <p className="text-xs text-muted">Contacts saved without a country code get {dial} when messages go from this number.</p>
          </div>
          {canPickOwner && !number ? (
            <div className="space-y-1.5">
              <Label htmlFor="qr-owner">Whose number is it?</Label>
              <Select id="qr-owner" value={owner} onChange={(e) => setOwner(e.target.value)}>
                {!hasOwn ? <option value="me">Mine</option> : null}
                <option value="shared">The account (shared line)</option>
                {people.map((p) => (
                  <option key={p.userId} value={p.userId}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <p className="text-xs text-muted">Replies to a team member&apos;s number are assigned to them, and messages to their contacts go from it.</p>
            </div>
          ) : null}
          {error ? <p className="text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={begin} disabled={pending}>
              {pending ? <RefreshCw className="animate-spin" /> : <QrCode />} {pending ? "Getting the QR…" : "Continue"}
            </Button>
          </div>
        </div>
      ) : null}

      {step === "scan" ? (
        <div className="space-y-4">
          <div className="grid gap-5 sm:grid-cols-[auto_1fr] sm:items-center">
            <div className="relative mx-auto grid size-[244px] place-items-center rounded-xl border border-line bg-white p-2">
              {view?.qrImage ? (
                // eslint-disable-next-line @next/next/no-img-element -- a data: URL made on the server
                <img src={view.qrImage} alt="WhatsApp QR code" width={226} height={226} />
              ) : expired ? (
                <div className="space-y-3 px-4 text-center text-muted">
                  <p>The code expired.</p>
                  <Button size="sm" onClick={begin} disabled={pending}>
                    <RefreshCw className={cn(pending && "animate-spin")} /> Get a new code
                  </Button>
                </div>
              ) : (
                <span className="flex flex-col items-center gap-2 text-muted">
                  <RefreshCw className="size-5 animate-spin" />
                  {view?.status === "connecting" ? "Linking…" : "Getting the QR…"}
                </span>
              )}
            </div>
            <ol className="space-y-3">
              {[
                <>Open WhatsApp on the phone with this number.</>,
                <>
                  Tap <b className="text-ink">Settings</b> (iPhone) or <b className="text-ink">⋮</b> (Android), then <b className="text-ink">Linked devices</b>.
                </>,
                <>
                  Tap <b className="text-ink">Link a device</b> and point the phone at this code.
                </>,
              ].map((text, i) => (
                <li key={i} className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-brand-soft text-xs font-semibold text-brand">{i + 1}</span>
                  <span className="pt-0.5 text-muted">{text}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-muted px-3 py-2 text-xs text-muted">
            {view?.status === "connecting" && !view.qrImage ? (
              <>
                <RefreshCw className="size-3.5 animate-spin" /> Scanned. Finishing the link, keep WhatsApp open on the phone…
              </>
            ) : waiting ? (
              <>
                <span className="relative flex size-2">
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
                  <span className="relative inline-flex size-2 rounded-full bg-success" />
                </span>
                Waiting for you to scan. The code refreshes by itself; keep this window open.
              </>
            ) : (
              <>
                <Smartphone className="size-3.5" /> Use the phone whose number is from {flag(country)} {countryName(options.find((o) => o.code === country)?.label ?? country)}.
              </>
            )}
          </div>
          {error ? <p className="text-danger">{error}</p> : null}
          <div className="flex justify-between gap-2">
            {!skipCountry ? (
              <Button variant="ghost" size="sm" onClick={() => setStep("country")}>
                <ChevronLeft /> Back
              </Button>
            ) : (
              <span />
            )}
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {step === "done" ? (
        <div className="space-y-5 text-center">
          <div className="mx-auto grid size-14 place-items-center rounded-full bg-success/10 text-success">
            <CheckCircle2 className="size-8" />
          </div>
          <div className="space-y-1">
            <p className="text-base font-semibold text-ink">WhatsApp connected</p>
            {view?.phone ? (
              <p className="text-lg font-medium text-ink tabular-nums">
                <span aria-hidden className="mr-1.5">{flag(linkedCountry ?? country)}</span>
                {formatPhone(view.phone.startsWith("+") ? view.phone : `+${view.phone}`)}
              </p>
            ) : null}
            <p className="text-muted">Messages and replies on this number now show in Conversations.</p>
          </div>
          <Button onClick={onClose}>Done</Button>
        </div>
      ) : null}
    </div>
  );
}

function Stepper({ step }: { step: Step }) {
  const at = STEPS.findIndex((s) => s.key === step);
  return (
    <ol className="flex items-center gap-2" aria-label="Steps">
      {STEPS.map((s, i) => (
        <li key={s.key} className="flex flex-1 items-center gap-2" aria-current={i === at ? "step" : undefined}>
          <span
            className={cn(
              "grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ring-1 ring-inset",
              i < at ? "bg-success text-white ring-success" : i === at ? "bg-brand text-on-brand ring-brand" : "bg-surface text-muted ring-line",
            )}
          >
            {i < at ? <Check className="size-3.5" /> : i + 1}
          </span>
          <span className={cn("text-xs font-medium", i === at ? "text-ink" : "text-muted")}>{s.label}</span>
          {i < STEPS.length - 1 ? <span className={cn("h-px flex-1", i < at ? "bg-success" : "bg-line")} /> : null}
        </li>
      ))}
    </ol>
  );
}

/** The option label without its leading flag (the flag is shown on its own next to the list). */
function countryName(label: string): string {
  return label.replace(/^\S+\s/, "");
}
