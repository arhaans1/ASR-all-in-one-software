"use client";

import { GROUP_COURSE_RULE_LABEL, GROUP_COURSE_RULES, type GroupCourseRule } from "@asr/core/group-course-rules";
import { useState } from "react";
import { Input, Select } from "@/components/ui";

/**
 * How a group gives a course (docs/COURSES.md "Who gets a course"), with the one extra field the choice needs: the level,
 * the days after joining or the date. `empty` is the "not in this group" choice on an existing row.
 */
export function GroupCourseFields({ name, rule, level, afterDays, opensOn, empty }: { name: string; rule: GroupCourseRule | ""; level?: number | null; afterDays?: number | null; opensOn?: string | null; empty?: string }) {
  const [mode, setMode] = useState<string>(rule);
  return (
    <>
      <Select name="mode" value={mode} onChange={(e) => setMode(e.target.value)} aria-label={`How the group gives ${name}`} className="h-8 w-auto text-sm">
        {empty ? <option value="">{empty}</option> : null}
        {GROUP_COURSE_RULES.map((r) => (
          <option key={r} value={r}>{GROUP_COURSE_RULE_LABEL[r]}</option>
        ))}
      </Select>
      {mode === "level" ? <Input name="level" type="number" min={2} max={20} defaultValue={level ?? ""} placeholder="Level" aria-label={`Level for ${name}`} className="h-8 w-20 text-sm" /> : null}
      {mode === "after_days" ? <Input name="afterDays" type="number" min={1} max={365} defaultValue={afterDays ?? 7} aria-label={`Days after joining for ${name}`} className="h-8 w-20 text-sm" /> : null}
      {mode === "on_date" ? <Input name="opensOn" type="date" defaultValue={opensOn ?? ""} aria-label={`Date ${name} opens`} className="h-8 w-auto text-sm" /> : null}
    </>
  );
}
