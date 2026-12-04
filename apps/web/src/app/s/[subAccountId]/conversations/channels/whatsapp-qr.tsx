"use client";

import { QrCode, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui";
import { linkWhatsAppQrAction, whatsAppQrStatusAction, type QrView } from "../actions";

type Target = { channelId: string } | { owner: string };

/**
 * Shows the QR to scan and waits until the phone is linked (polls the worker every 3 s). `target`: an existing number
 * (Scan QR / Reconnect) or a new one for `owner` ("me", a team member's id, or "shared").
 */
export function WhatsAppQrLink({ subAccountId, target, label, variant = "primary" }: { subAccountId: string; target: Target; label: string; variant?: "primary" | "secondary" }) {
  const router = useRouter();
  const [view, setView] = useState<QrView | null>(null);
  const [channelId, setChannelId] = useState<string | null>("channelId" in target ? target.channelId : null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const polls = useRef(0);

  const waiting = view?.status === "qr" || view?.status === "connecting";

  useEffect(() => {
    if (!waiting || !channelId) return;
    const t = setTimeout(async () => {
      polls.current += 1;
      if (polls.current > 60) {
        setView(null); // ~3 minutes: stop; a fresh click shows a new QR
        setError("The QR expired. Click the button again to get a new one.");
        return;
      }
      const r = await whatsAppQrStatusAction(subAccountId, channelId);
      if ("error" in r) return setError(r.error);
      setView(r.data);
      if (r.data.status === "connected") router.refresh();
    }, 3000);
    return () => clearTimeout(t);
  }, [view, waiting, subAccountId, channelId, router]);

  const begin = () =>
    start(async () => {
      setError(null);
      polls.current = 0;
      const r = await linkWhatsAppQrAction(subAccountId, channelId ? { channelId } : target);
      if ("error" in r) return setError(r.error);
      setChannelId(r.data.channelId);
      setView(r.data);
      if (r.data.status === "connected") router.refresh();
    });

  if (view?.status === "connected") return <p className="font-medium text-success">Linked{view.phone ? ` to ${view.phone}` : ""}.</p>;

  return (
    <div className="space-y-3">
      {view?.qrImage ? (
        <div className="flex flex-col items-start gap-3 sm:flex-row">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL made on the server */}
          <img src={view.qrImage} alt="WhatsApp QR code" width={220} height={220} className="rounded-lg border border-line bg-white p-2" />
          <ol className="list-decimal space-y-1 pl-5 text-muted">
            <li>Open WhatsApp on the phone you want to use.</li>
            <li>
              Tap <b className="text-ink">Settings</b> (iPhone) or <b className="text-ink">⋮</b> (Android) → <b className="text-ink">Linked devices</b>.
            </li>
            <li>
              Tap <b className="text-ink">Link a device</b> and point the phone at this code.
            </li>
            <li className="list-none pt-1 text-xs">The code refreshes by itself. Keep this page open until it says Linked.</li>
          </ol>
        </div>
      ) : waiting ? (
        <p className="flex items-center gap-2 text-muted">
          <RefreshCw className="size-4 animate-spin" /> Connecting to WhatsApp…
        </p>
      ) : null}
      {error ? <p className="text-danger">{error}</p> : null}
      {!waiting ? (
        <Button onClick={begin} disabled={pending} variant={variant} size="sm">
          <QrCode /> {pending ? "Getting the QR…" : label}
        </Button>
      ) : null}
    </div>
  );
}

/** Adds a number: admins pick whose it is (a team member or the shared line); others link their own. */
export function NewWhatsAppQr({ subAccountId, people, canPickOwner, hasOwn }: { subAccountId: string; people: { userId: string; name: string }[]; canPickOwner: boolean; hasOwn: boolean }) {
  const [owner, setOwner] = useState(hasOwn ? "shared" : "me");
  if (!canPickOwner) return hasOwn ? null : <WhatsAppQrLink subAccountId={subAccountId} target={{ owner: "me" }} label="Link my WhatsApp" />;
  return (
    <div className="space-y-2 rounded-lg border border-dashed border-line p-3">
      <label className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">Add a number for</span>
        <select value={owner} onChange={(e) => setOwner(e.target.value)} className="rounded-md border border-line bg-surface px-2 py-1 text-sm">
          {!hasOwn ? <option value="me">Me</option> : null}
          <option value="shared">The account (shared line)</option>
          {people.map((p) => (
            <option key={p.userId} value={p.userId}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {/* A new key restarts the flow when the owner changes. */}
      <WhatsAppQrLink key={owner} subAccountId={subAccountId} target={{ owner }} label="Show QR code" />
    </div>
  );
}
