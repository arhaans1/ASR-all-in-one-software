"use client";

import { useEffect } from "react";
import { alertsState, readAlerts } from "@/lib/team-alerts-store";

/**
 * On the pages that show a client's onboarding answers: marks the person's onboarding alerts read once the page is
 * really open. In the browser, not while the server renders: links fetch pages ahead on hover, which isn't opening them.
 */
export function OnboardingAlertsSeen({ subAccountId, ids }: { subAccountId: string; ids: string[] }) {
  const key = ids.join(",");
  useEffect(() => {
    // Not the ones just marked by the banner's own link.
    void readAlerts(subAccountId, key.split(",").filter((id) => id && !alertsState().hidden.has(id)));
  }, [subAccountId, key]);
  return null;
}
