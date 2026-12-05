"use client";

import { KeyRound, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, Input, Label } from "@/components/ui";
import { confirmAuthenticatorAction, removeAuthenticatorAction, startAuthenticatorAction } from "./actions";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

type Factor = { id: string; name: string; createdAt: string };
const DATE = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", year: "numeric" });

/** The person's authenticator apps: add one (scan, then confirm a code) or remove one. */
export function Authenticators({ factors }: { factors: Factor[] }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [name, setName] = useState("");
  const [setup, setSetup] = useState<{ factorId: string; qrCode: string; secret: string } | null>(null);
  const [code, setCode] = useState("");

  return (
    <div className="space-y-4">
      {factors.length ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {factors.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="flex items-center gap-2 text-ink">
                <KeyRound className="size-4 text-muted" /> {f.name}
                <span className="text-xs text-muted">added {DATE.format(new Date(f.createdAt))}</span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="text-danger"
                disabled={busy}
                onClick={() => {
                  if (!confirm(factors.length === 1 ? "Remove your only authenticator? Signing in will need just your password again." : `Remove "${f.name}"?`)) return;
                  start(async () => {
                    const r = await removeAuthenticatorAction(f.id);
                    if (!r.ok) return void toast.error(r.error);
                    toast.success("Removed.");
                    router.refresh();
                  });
                }}
              >
                <Trash2 /> Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      {setup ? (
        <div className="space-y-3 rounded-lg border border-line p-4">
          <p className="text-sm text-ink">1. Scan this with Google Authenticator, Microsoft Authenticator, 1Password or any authenticator app.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qrCode} alt="QR code for your authenticator app" className="size-44 rounded bg-white p-2" />
          <p className="text-xs text-muted">
            Can&apos;t scan? Type this key into the app: <code className="break-all rounded bg-surface-muted px-1 py-0.5 text-ink">{setup.secret}</code>
          </p>
          <div>
            <Label htmlFor="firstCode">2. Enter the 6-digit code it shows</Label>
            <Input id="firstCode" inputMode="numeric" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} />
          </div>
          <div className="flex gap-2">
            <Button
              disabled={busy}
              onClick={() =>
                start(async () => {
                  const r = await confirmAuthenticatorAction(setup.factorId, code);
                  if (!r.ok) return void toast.error(r.error);
                  toast.success("Two-step sign-in is on.");
                  setSetup(null);
                  setCode("");
                  setName("");
                  router.refresh();
                })
              }
            >
              Turn on
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setSetup(null)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <Label htmlFor="authName">{factors.length ? "Add another device" : "Name this device"}</Label>
            <Input id="authName" maxLength={60} placeholder="My phone" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <Button
            disabled={busy}
            onClick={() =>
              start(async () => {
                const r = await startAuthenticatorAction(name);
                if (!r.ok) return void toast.error(r.error);
                setSetup(r.data);
              })
            }
          >
            <KeyRound /> {factors.length ? "Add authenticator" : "Set up two-step sign-in"}
          </Button>
        </div>
      )}
    </div>
  );
}
