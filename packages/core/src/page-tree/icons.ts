/** Icons sections and elements can show (lucide names; the renderer maps them). */
export const ICONS = [
  "check", "star", "zap", "shield", "heart", "clock", "phone", "map-pin",
  "users", "sparkles", "trophy", "calendar", "smile", "award", "leaf", "rocket",
] as const;
export type IconName = (typeof ICONS)[number];
