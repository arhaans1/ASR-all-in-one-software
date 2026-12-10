"use server";

import { disconnectMyCalendar, disconnectMyComposioGoogle, disconnectMyZoom } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireUser } from "@/lib/session";

export async function disconnectMyCalendarAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await asUser((tx) => disconnectMyCalendar(tx, user.sub));
    revalidatePath("/account/calendar");
    return { message: "Disconnected." };
  });
}

export async function disconnectMyZoomAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await asUser((tx) => disconnectMyZoom(tx, user.sub));
    revalidatePath("/account/calendar");
    return { message: "Zoom disconnected." };
  });
}

export async function disconnectMyComposioGoogleAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUser();
    await asUser((tx) => disconnectMyComposioGoogle(tx, user.sub));
    revalidatePath("/account/calendar");
    return { message: "Google Calendar disconnected." };
  });
}
