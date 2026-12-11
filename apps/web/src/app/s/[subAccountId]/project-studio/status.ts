/** A Studio item's review status, as a label and badge tone. */
export const STUDIO_STATUS = {
  draft: ["Draft", "neutral"],
  in_review: ["In review", "warning"],
  changes_requested: ["Changes requested", "danger"],
  approved: ["Approved", "success"],
} as const;

export const studioStatus = (status: string) => STUDIO_STATUS[status as keyof typeof STUDIO_STATUS] ?? STUDIO_STATUS.draft;
