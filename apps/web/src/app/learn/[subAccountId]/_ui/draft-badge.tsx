/**
 * A draft course, open only to the team's own portal enrollment (docs/COURSES.md "Team in the portal"): students never
 * see drafts, so this tells the team member it isn't live yet.
 */
export function DraftBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`rounded-full bg-amber-400 px-2 py-0.5 text-[13px] font-semibold text-[#1c1917] shadow-sm ${className}`}
      title="Only your team sees this course until it's published."
      data-testid="draft-badge"
    >
      Draft
    </span>
  );
}
