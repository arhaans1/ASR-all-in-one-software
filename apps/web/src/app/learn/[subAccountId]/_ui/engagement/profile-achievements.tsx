import type { StudentEngagement } from "@asr/core";
import { Award, CalendarCheck, Flame } from "lucide-react";
import { NamedIcon } from "../icon";
import { eChip } from "./styles";

/**
 * A member's badges and streaks on their profile (docs/COMMUNITY.md "Badges"), in the profile's achievements slot.
 * Only badges and streaks are shown: the rest of `student_engagement` (points log, celebrations, board preferences)
 * stays with the member. Renders nothing when there's nothing earned yet, so the slot stays empty.
 */
export function ProfileAchievements({ e, me }: { e: Pick<StudentEngagement, "badges" | "streaks"> | null; me: boolean }) {
  if (!e) return null;
  const activity = e.streaks?.activity?.current ?? 0;
  const checkin = e.streaks?.checkin?.current ?? 0;
  const longest = Math.max(e.streaks?.activity?.longest ?? 0, e.streaks?.checkin?.longest ?? 0);
  const badges = e.badges ?? [];
  if (!badges.length && !activity && !checkin && !longest) return null;
  return (
    <div data-profile-achievements className="mt-3 space-y-2">
      {activity || checkin || longest ? (
        <ul aria-label="Streaks" className="flex flex-wrap gap-1.5">
          {activity ? (
            <li data-streak="activity" className={eChip}>
              <Flame className="size-3.5 text-[var(--warning)]" aria-hidden="true" /> {activity}-day streak
            </li>
          ) : null}
          {checkin ? (
            <li data-streak="checkin" className={eChip}>
              <CalendarCheck className="size-3.5 text-[var(--success)]" aria-hidden="true" /> {checkin}-day check-in streak
            </li>
          ) : null}
          {longest > Math.max(activity, checkin) ? (
            <li data-streak="longest" className={eChip}>
              Longest: {longest} days
            </li>
          ) : null}
        </ul>
      ) : null}
      {badges.length ? (
        <ul aria-label={me ? "Your badges" : "Badges"} className="flex flex-wrap gap-1.5">
          {badges.map((b) => (
            <li key={b.id} data-badge={b.id} title={b.description ?? undefined} className={`${eChip} text-[var(--text)]`} style={b.color && /^#[0-9a-f]{3,8}$/i.test(b.color) ? { backgroundColor: `color-mix(in srgb, ${b.color} 14%, var(--surface-alt))` } : undefined}>
              {b.image_url?.startsWith("https://") ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={b.image_url} alt="" loading="lazy" decoding="async" className="size-4 rounded-full object-cover" />
              ) : (
                <NamedIcon name={b.icon} fallback={<Award className="size-3.5 text-[var(--primary)]" aria-hidden="true" />} className="size-3.5" />
              )}
              {b.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
