"use client";

import { QrCode, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui";
import { linkWhatsAppQrAction, whatsAppQrStatusAction, type QrView } from "../actions";

/** Shows the QR to scan and waits until the phone is linked (polls the worker every 3 s). */
export function WhatsAppQrLink({ subAccountId, relink }: { subAccountId: string; relink: boolean }) {
  const router = useRouter();
  const [view, setView] = useState<QrView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const polls = useRef(0);

  const waiting = view?.status === "qr" || view?.status === "connecting";

  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(async () => {
      polls.current += 1;
      if (polls.current > 60) {
        setView(null); // ~3 minutes: stop; a fresh click shows a new QR
        setError("The QR expired. Click “Show QR code” to get a new one.");
        return;
      }
      const r = await whatsAppQrStatusAction(subAccountId);
      if ("error" in r) return setError(r.error);
      setView(r.data);
      if (r.data.status === "connected") router.refresh();
    }, 3000);
    return () => clearTimeout(t);
  }, [view, waiting, subAccountId, router]);

  const begin = () =>
    start(async () => {
      setError(null);
      polls.current = 0;
      const r = await linkWhatsAppQrAction(subAccountId);
      if ("error" in r) return setError(r.error);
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
        <Button onClick={begin} disabled={pending} variant={relink ? "secondary" : "primary"}>
          <QrCode /> {pending ? "Getting the QR…" : relink ? "Link again" : "Show QR code"}
        </Button>
      ) : null}
    </div>
  );
}
