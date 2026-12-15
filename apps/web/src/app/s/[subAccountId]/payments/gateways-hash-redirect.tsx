"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Old links to the gateway cards on the Products tab (`/payments#gateways`) open the Connect Gateway tab instead. The
 * hash never reaches the server, so this runs in the browser; `?tab=gateways` is redirected by the page itself.
 */
export function GatewaysHashRedirect({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    const hash = window.location.hash.slice(1);
    if (hash === "gateways") router.replace(href);
    else if (hash.startsWith("gateway-")) router.replace(`${href}#${hash}`);
  }, [href, router]);
  return null;
}
