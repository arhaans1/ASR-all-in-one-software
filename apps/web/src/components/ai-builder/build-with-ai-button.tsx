"use client";

import { Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button, type ButtonSize, type ButtonVariant } from "@/components/ui";
import { startBuildAction } from "@/app/s/[subAccountId]/build/actions";

/**
 * "Build with AI" (docs/AI-BUILDER.md): starts a build, about a funnel, website or page when given, and opens it. For
 * the Funnels and Pages lists, a funnel and the page editor (their owners place it).
 */
export function BuildWithAiButton({
  subAccountId,
  targetKind,
  targetId,
  title,
  prompt,
  label = "Build with AI",
  variant = "secondary",
  size = "md",
}: {
  subAccountId: string;
  targetKind?: "funnel" | "website" | "page";
  targetId?: string;
  title?: string;
  /** Sent as the first message once the build opens. */
  prompt?: string;
  label?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      const res = await startBuildAction(subAccountId, { targetKind, targetId, title });
      if (!res.ok) return void toast.error(res.error);
      router.push(`/s/${subAccountId}/build/${res.data.id}${prompt ? `?q=${encodeURIComponent(prompt)}` : ""}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" variant={variant} size={size} disabled={busy} onClick={() => void start()}>
      <Sparkles /> {busy ? "Opening…" : label}
    </Button>
  );
}
