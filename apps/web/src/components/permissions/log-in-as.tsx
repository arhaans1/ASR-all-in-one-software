"use client";

import { LogIn } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { startImpersonationAction } from "@/app/support-actions";
import { Button } from "../ui";
import { accountHome } from "@/lib/account-home";

/** Start "log in as" for one team member (needs users.impersonate; the database checks rank). */
export function LogInAs({ subAccountId, userId, name }: { subAccountId: string; userId: string; name: string }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      title={`See the app exactly as ${name} does`}
      onClick={() =>
        start(async () => {
          const res = await startImpersonationAction(subAccountId, userId);
          if (!res.ok) return void toast.error(res.error);
          router.push(accountHome(subAccountId));
          router.refresh();
        })
      }
    >
      <LogIn /> Log in as
    </Button>
  );
}
