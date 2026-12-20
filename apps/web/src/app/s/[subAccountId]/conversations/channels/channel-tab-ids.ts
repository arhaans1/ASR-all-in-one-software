/** The Channels page's tabs, as they appear in `?tab=` (shared by the page on the server and its tab bar). */
export const CHANNEL_TABS = ["whatsapp", "email", "chat"] as const;
export type ChannelTabId = (typeof CHANNEL_TABS)[number];

export const isChannelTab = (v: unknown): v is ChannelTabId => typeof v === "string" && (CHANNEL_TABS as readonly string[]).includes(v);
