/** Social networks for "Social links" (email blocks and page sections): name and brand colour ("" = the theme's). Browser-safe. */
export const SOCIAL_NETWORKS = {
  facebook: { label: "Facebook", color: "#1877F2" },
  instagram: { label: "Instagram", color: "#E4405F" },
  youtube: { label: "YouTube", color: "#FF0000" },
  linkedin: { label: "LinkedIn", color: "#0A66C2" },
  x: { label: "X", color: "#000000" },
  whatsapp: { label: "WhatsApp", color: "#1DA851" },
  telegram: { label: "Telegram", color: "#229ED9" },
  website: { label: "Website", color: "" },
} as const;

export type SocialNetwork = keyof typeof SOCIAL_NETWORKS;
export const SOCIAL_NETWORK_KEYS = Object.keys(SOCIAL_NETWORKS) as [SocialNetwork, ...SocialNetwork[]];
