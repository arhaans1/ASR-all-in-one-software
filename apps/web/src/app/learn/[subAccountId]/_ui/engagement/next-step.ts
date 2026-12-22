import "server-only";
import { describeLevelStep, type LevelCard, type LevelCardStep, type StudentEngagement, type StudentHome } from "@asr/core";
import { portalHome } from "@/lib/portal-base";

/** What to do next: a sentence and where it happens. `checkin` is the button right there; no `href`: nothing to open. */
export type NextStep = { kind: "checkin" | "link" | "text"; text: string; label?: string; href?: string };

/** A step in words, with its lesson, channel or challenge's name. */
export function stepText(step: LevelCardStep): string {
  const names: Record<string, string> = {};
  if (step.name) for (const v of Object.values(step.config)) if (typeof v === "string") names[v] = step.name;
  return describeLevelStep({ kind: step.kind, config: step.config, label: step.label } as Parameters<typeof describeLevelStep>[0], names);
}

/** Where in the portal a step is done; null when it's not one place (an action the team records). */
export function stepHref(step: LevelCardStep, base: string): string | null {
  if (step.course_id) return `${base}/c/${step.course_id}${step.lesson_id ? `?l=${step.lesson_id}` : ""}`;
  if (step.channel_id) return step.general ? portalHome(base, `?c=${step.channel_id}`) : step.community_id ? `${base}/groups/${step.community_id}?c=${step.channel_id}` : null;
  if (step.app_slug) return `${base}/apps/${step.app_slug}`;
  switch (step.kind) {
    case "challenge_completed":
      return step.challenge_id ? `${base}/challenges/${step.challenge_id}` : `${base}/challenges`;
    case "events_attended":
      return `${base}/calendar`;
    case "activity_streak":
      return portalHome(base);
    default:
      return null;
  }
}

/** A paid-programme level's way in: the programme's Upgrade page, else its product; null when neither is set up. */
export function tierHref(tier: NonNullable<LevelCard["tier"]>, base: string): string | null {
  return tier.group_id ? `${base}/groups/${tier.group_id}` : tier.product_id ? `${base}/buy/${tier.product_id}` : null;
}

/** Where a points rule is earned. */
export function ruleHref(key: string, base: string): string | null {
  switch (key) {
    case "post":
    case "intro_post":
      return portalHome(base, "?compose=1");
    case "comment":
    case "like_received":
      return portalHome(base);
    case "lesson_completed":
    case "module_completed":
    case "course_completed":
      return `${base}/learning`;
    case "event_rsvp":
    case "event_attended":
    case "replay_watched":
      return `${base}/calendar`;
    case "challenge_task_done":
    case "challenge_completed":
      return `${base}/challenges`;
    default:
      return null;
  }
}

/**
 * The one best next thing for the member's next level: join its programme when that's what is missing, then its first
 * step that isn't done, then points (today's check-in, else whichever of a lesson or a post pays more). Null for the
 * team and when nothing can be suggested.
 */
export function nextStep(e: StudentEngagement, base: string, courses: StudentHome["courses"]): NextStep | null {
  if (e.earns === false) return null;
  const next = e.next_level;
  if (next?.tier && !next.tier.held) {
    const href = tierHref(next.tier, base);
    return href
      ? { kind: "link", text: `Level ${next.level} is for ${next.tier.name} members.`, label: `See ${next.tier.name}`, href }
      : { kind: "text", text: `Level ${next.level} is for ${next.tier.name} members. Ask the team how to join.` };
  }
  const canCheckIn = e.checkins_enabled && !e.checked_in_today;
  const step = next && next.unlock_mode !== "points" ? next.steps?.find((s) => !s.done) : undefined;
  if (step) {
    const text = stepText(step);
    if (step.kind === "checkin_streak") return canCheckIn ? { kind: "checkin", text } : { kind: "text", text: `${text}. You're done for today, come back tomorrow.` };
    const href = stepHref(step, base);
    return href ? { kind: "link", text, label: step.course_id ? "Go to the lesson" : step.channel_id ? "Open the channel" : "Let's go", href } : { kind: "text", text };
  }
  const pays = (key: string) => e.rules.find((r) => r.key === key)?.points ?? 0;
  const plus = (p: number) => `+${p} ${p === 1 ? "point" : "points"}`;
  if (canCheckIn && pays("daily_check_in") > 0) return { kind: "checkin", text: `Check in for today: ${plus(pays("daily_check_in"))}.` };
  const lesson = courses.find((c) => c.next_lesson);
  const lessonPays = lesson ? pays("lesson_completed") : 0;
  if (lesson?.next_lesson && lessonPays > 0 && lessonPays >= pays("post"))
    return { kind: "link", text: `Finish "${lesson.next_lesson.title}": ${plus(lessonPays)}.`, label: "Continue learning", href: `${base}/c/${lesson.id}?l=${lesson.next_lesson.id}` };
  if (pays("post") > 0) return { kind: "link", text: `Share something with the community: ${plus(pays("post"))}.`, label: "Write a post", href: portalHome(base, "?compose=1") };
  if (pays("comment") > 0) return { kind: "link", text: `Reply to someone's post: ${plus(pays("comment"))}.`, label: "Open the feed", href: portalHome(base) };
  return null;
}
