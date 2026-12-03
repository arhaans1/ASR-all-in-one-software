"use client";

import { MoreHorizontal } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { setAppointmentStatusAction } from "@/app/s/[subAccountId]/calendars/actions";
import { Button } from "./ui";
import { DropdownItem, DropdownMenu } from "./ui/overlay";

const ACTIONS = [
  { status: "completed", label: "Mark as completed" },
  { status: "no_show", label: "Mark as no-show" },
  { status: "cancelled", label: "Cancel appointment" },
  { status: "booked", label: "Mark as booked again" },
] as const;

export function AppointmentActions({ subAccountId, appointmentId, status }: { subAccountId: string; appointmentId: string; status: string }) {
  const [pending, start] = useTransition();
  return (
    <DropdownMenu trigger={<Button size="sm" variant="ghost" aria-label="Appointment actions" disabled={pending}><MoreHorizontal /></Button>}>
      {ACTIONS.filter((a) => a.status !== status && (status !== "pending_payment" || a.status === "booked" || a.status === "cancelled")).map((a) => (
        <DropdownItem
          key={a.status}
          danger={a.status === "cancelled"}
          onSelect={() =>
            start(async () => {
              const res = await setAppointmentStatusAction(subAccountId, appointmentId, a.status);
              if (res.ok) toast.success("Appointment updated.");
              else toast.error(res.error);
            })
          }
        >
          {status === "pending_payment" && a.status === "booked" ? "Confirm booking (paid another way)" : a.label}
        </DropdownItem>
      ))}
    </DropdownMenu>
  );
}
