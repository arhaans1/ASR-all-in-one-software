import { cn } from "@/components/ui";
import styles from "./card-icons.module.css";

/**
 * The deal cards' icons. Each card used to repeat up to nine inline lucide <svg>s (about 400 bytes and three to seven
 * elements each), a third of the board's HTML on a big pipeline. Now each is one empty <span> painted in the text
 * colour through a CSS mask of the same lucide shape, defined once in card-icons.module.css. A <use> sprite was tried
 * first: smaller HTML, but the browser styles a copy of the icon for every <use>, which cost more than it saved.
 */
export const CARD_ICONS = {
  "building-2": styles.building2,
  "calendar-plus": styles.calendarPlus,
  clock: styles.clock,
  mail: styles.mail,
  "message-square": styles.messageSquare,
  "panel-right-open": styles.panelRightOpen,
  phone: styles.phone,
  "sticky-note": styles.stickyNote,
  tag: styles.tag,
  user: styles.user,
};

export type CardIconName = keyof typeof CARD_ICONS;

/** `className` sets the size (size-3.5 on the cards), as it did on the lucide icon. */
export function CardIcon({ name, className }: { name: CardIconName; className: string }) {
  return <span aria-hidden="true" className={cn(styles.icon, CARD_ICONS[name], className)} />;
}
