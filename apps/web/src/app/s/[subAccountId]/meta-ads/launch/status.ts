import type { LaunchStatus } from "@asr/core/meta-ads-launch-spec";

export const LAUNCH_STATUS: Record<LaunchStatus, { label: string; tone: "neutral" | "brand" | "success" | "danger" | "warning" }> = {
  draft: { label: "Draft", tone: "neutral" },
  launching: { label: "Creating in Meta…", tone: "brand" },
  processing: { label: "Meta is preparing the video", tone: "brand" },
  paused: { label: "In Meta, paused", tone: "warning" },
  active: { label: "Active", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
};
