"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * The toast when a locked client was sent to Onboarding from another page or a locked menu item
 * (docs/ONBOARDING-REVAMP.md "Onboarding lock"). The page gives it a new key on every visit, so each redirect shows it.
 */
export function LockedToast({ message }: { message: string }) {
  useEffect(() => {
    toast(message, { id: "onboarding-locked" });
  }, [message]);
  return null;
}
