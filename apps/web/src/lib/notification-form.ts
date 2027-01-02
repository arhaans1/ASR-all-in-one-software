import { type ChannelSwitches, NOTIFICATION_CHANNELS, notificationType } from "@asr/core";

/** The switches a NotificationMatrix form sent, one entry per row it showed (an unticked box isn't sent). */
export function readMatrix(form: FormData): ({ type: string; sound?: boolean } & ChannelSwitches)[] {
  const types = form.getAll("type").filter((t): t is string => typeof t === "string");
  return [...new Set(types)].map((type) => {
    const on = Object.fromEntries(NOTIFICATION_CHANNELS.map((c) => [c, form.has(`${type}:${c}`)])) as ChannelSwitches;
    return { type, ...on, ...(notificationType(type)?.sound ? { sound: form.has(`${type}:sound`) } : {}) };
  });
}
