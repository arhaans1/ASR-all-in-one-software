/** Team Chat webhooks (docs/COMM-HUB.md "Webhooks"): the words, limits and types the browser needs too. */

export const COMM_WEBHOOK_CHAT_TYPES = ["client", "internal_team", "group", "dm"] as const;
export type CommWebhookChatType = (typeof COMM_WEBHOOK_CHAT_TYPES)[number];
export const COMM_WEBHOOK_CHAT_LABELS: Record<CommWebhookChatType, string> = {
  client: "Client chats",
  internal_team: "Internal Team",
  group: "Private groups",
  dm: "Direct messages",
};
export const COMM_WEBHOOK_FILTER_MODES = ["all", "selected"] as const;
export type CommWebhookFilterMode = (typeof COMM_WEBHOOK_FILTER_MODES)[number];

export const COMM_WEBHOOK_SIGNATURE_HEADER = "X-ASR-Signature";
export const COMM_WEBHOOK_MESSAGE_EVENT = "team_chat.message.created";
export const COMM_WEBHOOK_TEST_EVENT = "team_chat.webhook.test";

/** A webhook as its owner sees it: never the signing secret, only its last 4 characters. */
export type CommWebhook = {
  id: string;
  scope: "personal" | "agency";
  name: string;
  url: string;
  secretLast4: string;
  enabled: boolean;
  clientFilterMode: CommWebhookFilterMode;
  includedSubAccountIds: string[];
  excludedSubAccountIds: string[];
  chatTypes: CommWebhookChatType[];
  skipOwnMessages: boolean;
  /** The last attempt, test pings included. */
  lastDeliveredAt: string | null;
  lastStatusCode: number | null;
  lastError: string | null;
  createdAt: string;
};
