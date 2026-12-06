"use client";

import type { LaunchView } from "@asr/core";
import { Copy, Loader2, Pause, Pencil, Play, Rocket, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { toast } from "sonner";
import { Button, ButtonLink, Card, CardBody, CardHeader } from "@/components/ui";
import { deleteLaunchAction, launchAction, saveLaunchDraftAction, setLaunchActiveAction } from "../../actions";

export function LaunchControls({ subAccountId, launch }: { subAccountId: string; launch: LaunchView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const base = `/s/${subAccountId}/meta-ads`;
  const created = !!launch.ids.ad;

  // A video Meta is still preparing: carry on every few seconds until the ad exists.
  useEffect(() => {
    if (launch.status !== "processing") return;
    const t = setTimeout(() => void launchAction(subAccountId, launch.id).then(() => router.refresh()), 6000);
    return () => clearTimeout(t);
  }, [launch.status, launch.id, subAccountId, router]);

  const run = (fn: () => Promise<{ ok: true; data: LaunchView } | { ok?: false; error: string }>, done: (v: LaunchView) => string | null) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return void toast.error(r.error);
      if (r.data.status === "failed") toast.error(r.data.error ?? "Meta refused it.");
      else {
        const msg = done(r.data);
        if (msg) toast.success(msg);
      }
      router.refresh();
    });

  const duplicate = () =>
    start(async () => {
      const copy = { ...launch.payload, campaign: { ...launch.payload.campaign, name: `${launch.payload.campaign.name} (copy)`.slice(0, 200) } };
      const r = await saveLaunchDraftAction(subAccountId, copy, null, launch.adAccountId);
      if (!r.ok) return void toast.error(r.error);
      router.push(`${base}/launch/${r.data.id}/edit`);
    });

  const remove = () =>
    start(async () => {
      if (!confirm("Delete this draft?")) return;
      const r = await deleteLaunchAction(subAccountId, launch.id);
      if (!r.ok) return void toast.error(r.error);
      router.push(`${base}?tab=campaigns`);
    });

  return (
    <Card>
      <CardHeader title="Actions" description={created ? "It's in Meta. Activating starts spending." : "Created paused. Nothing spends until you activate it."} />
      <CardBody className="flex flex-col gap-2">
        {!created ? (
          <Button onClick={() => run(() => launchAction(subAccountId, launch.id), (v) => (v.status === "processing" ? "Meta is preparing the video…" : "Created in Meta, paused."))} disabled={pending || launch.status === "processing"}>
            {pending || launch.status === "processing" ? <Loader2 className="animate-spin" /> : <Rocket />}
            {launch.status === "processing" ? "Preparing the video…" : launch.status === "failed" ? "Try again" : "Create in Meta (paused)"}
          </Button>
        ) : launch.status === "active" ? (
          <Button variant="secondary" onClick={() => run(() => setLaunchActiveAction(subAccountId, launch.id, false), () => "Paused.")} disabled={pending}>
            <Pause /> Pause
          </Button>
        ) : (
          <Button
            onClick={() => {
              if (confirm("Activate this campaign? Meta reviews the ad, then it starts spending the budget.")) run(() => setLaunchActiveAction(subAccountId, launch.id, true), () => "Activated. Meta reviews the ad before it runs.");
            }}
            disabled={pending}
          >
            <Play /> Activate
          </Button>
        )}
        {!launch.ids.campaign && ["draft", "failed"].includes(launch.status) ? (
          <ButtonLink href={`${base}/launch/${launch.id}/edit`} variant="secondary">
            <Pencil /> Edit
          </ButtonLink>
        ) : null}
        <Button variant="ghost" onClick={duplicate} disabled={pending}>
          <Copy /> Duplicate
        </Button>
        {!launch.ids.campaign ? (
          <Button variant="ghost" onClick={remove} disabled={pending}>
            <Trash2 /> Delete draft
          </Button>
        ) : null}
      </CardBody>
    </Card>
  );
}
