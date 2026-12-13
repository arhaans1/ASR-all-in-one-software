import { GROUP_COURSE_MODE_LABEL, type GroupCourseMode } from "@asr/core";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Input, Select } from "@/components/ui";
import { addGroupCourseAction, setGroupCourseAction } from "./group-course-actions";

/**
 * One row of "Courses in this group" (docs/COURSES.md "Courses in a group"): how the group gives this course, or not at
 * all. Used on a group's settings (one row per course) and a course's settings (one row per group).
 */
export function GroupCourseRow({
  subAccountId,
  communityId,
  courseId,
  title,
  hint,
  mode,
  level,
}: {
  subAccountId: string;
  communityId: string;
  courseId: string;
  title: string;
  hint?: string;
  mode: GroupCourseMode | null;
  level: number | null;
}) {
  return (
    <li className="px-5 py-3" data-group-course={title}>
      <ActionForm action={setGroupCourseAction.bind(null, subAccountId, communityId, courseId)} className="flex flex-wrap items-center gap-2">
        <div className="min-w-40 flex-1">
          <p className="text-sm font-medium text-ink">{title}</p>
          {hint ? <p className="text-xs text-muted">{hint}</p> : null}
        </div>
        <Select name="mode" defaultValue={mode ?? ""} aria-label={`How the group gives ${title}`} className="h-8 w-auto text-sm">
          <option value="">Not in this group</option>
          <option value="included">{GROUP_COURSE_MODE_LABEL.included}</option>
          <option value="level">{GROUP_COURSE_MODE_LABEL.level}</option>
          <option value="paid">{GROUP_COURSE_MODE_LABEL.paid}</option>
        </Select>
        <Input name="level" type="number" min={2} max={9} defaultValue={level ?? ""} placeholder="Level" aria-label={`Level for ${title}`} className="h-8 w-20 text-sm" />
        <SubmitButton variant="secondary" size="sm" aria-label={`Save ${title}`}>Save</SubmitButton>
      </ActionForm>
    </li>
  );
}

export const GROUP_COURSES_HELP =
  "“Everyone in the group gets it”: members have the course while they're in the group (leaving takes away only what the group gave; a course they bought stays). “Unlocks at a level”: members open it themselves once they reach the level (enter 2 to 9). “Paid”: the group shows it with its price.";

/**
 * "Add a course" on a group (courseId unset) or "Add to a group" on a course (communityId unset): pick the other one and
 * how the group gives it.
 */
export function AddGroupCourse({
  subAccountId,
  communityId,
  courseId,
  options,
}: {
  subAccountId: string;
  communityId?: string;
  courseId?: string;
  options: { id: string; label: string }[];
}) {
  if (!options.length) return null;
  const what = communityId ? "Course to add" : "Group to add it to";
  return (
    <ActionForm action={addGroupCourseAction.bind(null, subAccountId, { communityId, courseId })} className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
      <Select name="pick" defaultValue="" aria-label={what} className="h-8 w-auto min-w-40 flex-1 text-sm">
        <option value="">{communityId ? "Add a course…" : "Add to a group…"}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>{o.label}</option>
        ))}
      </Select>
      <Select name="mode" defaultValue="included" aria-label="How the group gives it" className="h-8 w-auto text-sm">
        <option value="included">{GROUP_COURSE_MODE_LABEL.included}</option>
        <option value="level">{GROUP_COURSE_MODE_LABEL.level}</option>
        <option value="paid">{GROUP_COURSE_MODE_LABEL.paid}</option>
      </Select>
      <Input name="level" type="number" min={2} max={9} placeholder="Level" aria-label="Unlock level" className="h-8 w-20 text-sm" />
      <SubmitButton variant="secondary" size="sm">Add</SubmitButton>
    </ActionForm>
  );
}
