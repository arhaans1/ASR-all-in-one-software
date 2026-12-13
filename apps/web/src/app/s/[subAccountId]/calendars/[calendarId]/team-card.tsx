"use client";

import { WEEKDAYS, type WeeklyHours } from "@asr/core/availability";
import { Check, Loader2, Trash2, Users } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Input,
  Label,
  Select,
} from "@/components/ui";
import { saveCalendarTeamAction } from "../actions";

type Member = {
  userId: string;
  name: string;
  priority: number;
  weeklyHours: WeeklyHours | null;
};
type Candidate = { userId: string; name: string; email: string };

const DAY = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};
const PRIORITY = { 1: "High", 2: "Medium", 3: "Low" } as const;

/** One person, a round-robin team that shares the bookings, or a collective team that all attend (GHL-style). */
export function TeamCard({
  subAccountId,
  calendarId,
  initial,
  candidates,
  calendarHours,
  pipelines,
}: {
  subAccountId: string;
  calendarId: string;
  initial: {
    kind: string;
    distribution: string;
    assignLead: string;
    leadPipelineId: string | null;
    visitorPicksHost?: boolean;
    members: Member[];
    ownerUserId: string | null;
  };
  candidates: Candidate[];
  calendarHours: WeeklyHours;
  pipelines: { id: string; name: string }[];
}) {
  const [kind, setKind] = useState(
    initial.kind === "round_robin" || initial.kind === "collective"
      ? initial.kind
      : "single",
  );
  const [distribution, setDistribution] = useState(
    initial.distribution === "equal" ? "equal" : "availability",
  );
  const [assignLead, setAssignLead] = useState(
    initial.assignLead === "always" || initial.assignLead === "off"
      ? initial.assignLead
      : "if_unowned",
  );
  const [leadPipelineId, setLeadPipelineId] = useState(
    initial.leadPipelineId ?? "",
  );
  const [visitorPicksHost, setVisitorPicksHost] = useState(!!initial.visitorPicksHost);
  const [members, setMembers] = useState(initial.members);
  const [owner, setOwner] = useState(initial.ownerUserId ?? "");
  const [dirty, setDirty] = useState(false);
  const [pending, start] = useTransition();
  const touch = () => setDirty(true);
  const update = (userId: string, patch: Partial<Member>) => {
    setMembers((list) =>
      list.map((m) => (m.userId === userId ? { ...m, ...patch } : m)),
    );
    touch();
  };
  const available = candidates.filter(
    (c) => !members.some((m) => m.userId === c.userId),
  );
  const save = () =>
    start(async () => {
      const r = await saveCalendarTeamAction(subAccountId, calendarId, {
        kind,
        distribution,
        assignLead,
        leadPipelineId: leadPipelineId || null,
        visitorPicksHost,
        ownerUserId: owner || null,
        members: members.map((m) => ({
          userId: m.userId,
          priority: m.priority,
          weeklyHours: m.weeklyHours,
        })),
      });
      if (!r.ok) return void toast.error(r.error);
      setDirty(false);
      toast.success("Team saved.");
    });

  return (
    <Card className="mt-6">
      <CardHeader
        title="Who takes these bookings"
        description="One person, a team that shares bookings round robin, or a team that all meet the visitor together. A team member is busy whenever they have a booking on any calendar."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {kind === "round_robin" ? (
              <Badge tone="brand">Round robin · {members.length}</Badge>
            ) : null}
            {kind === "collective" ? (
              <Badge tone="brand">Collective · {members.length}</Badge>
            ) : null}
            <Button size="sm" onClick={save} disabled={pending || !dirty}>
              {pending ? <Loader2 className="animate-spin" /> : <Check />}{" "}
              {dirty ? "Save" : "Saved"}
            </Button>
          </div>
        }
      />
      <CardBody className="space-y-5 text-sm">
        <div className="flex flex-wrap gap-4">
          {[
            ["single", "One person (this calendar's hours)"],
            ["round_robin", "Round robin: share bookings among a team"],
            ["collective", "Collective: the whole team attends every booking"],
          ].map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 text-ink">
              <input
                type="radio"
                name="cal-kind"
                className="accent-brand"
                checked={kind === value}
                onChange={() => (setKind(value!), touch())}
              />
              {label}
            </label>
          ))}
        </div>

        {kind === "single" ? (
          <div className="max-w-sm">
            <Label htmlFor="cal-owner">Host</Label>
            <Select
              id="cal-owner"
              value={owner}
              onChange={(e) => (setOwner(e.target.value), touch())}
            >
              <option value="">No one in particular</option>
              {candidates.map((c) => (
                <option key={c.userId} value={c.userId}>
                  {c.name}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-muted">
              Their own Google calendar (My profile → Calendar) blocks busy
              times and gets the bookings, with Meet links.
            </p>
          </div>
        ) : null}

        {kind === "collective" ? (
          <p className="max-w-2xl text-xs text-muted">
            A time is offered only when every team member is free and within
            their hours. Each booking blocks all of them, on this and every
            other calendar.
          </p>
        ) : null}

        {kind !== "single" ? (
          <>
            {kind === "round_robin" ? (
              <>
                <div className="max-w-md">
                  <Label htmlFor="rr-dist">Who gets the next booking</Label>
                  <Select
                    id="rr-dist"
                    value={distribution}
                    onChange={(e) => (setDistribution(e.target.value), touch())}
                  >
                    <option value="availability">
                      Optimize for availability: highest priority who&apos;s
                      free, then whoever was booked least recently
                    </option>
                    <option value="equal">
                      Equal distribution: whoever has had the fewest bookings in
                      the last 30 days
                    </option>
                  </Select>
                </div>

                <div className="max-w-2xl">
                  <label className="flex items-center gap-2 text-ink">
                    <input
                      type="checkbox"
                      className="accent-brand"
                      checked={visitorPicksHost}
                      onChange={(e) => (setVisitorPicksHost(e.currentTarget.checked), touch())}
                    />
                    Visitors pick who they meet
                  </label>
                  <p className="mt-1 text-xs text-muted">
                    {visitorPicksHost
                      ? "The booking page lists the team by name with \"Anyone available\" first; a visitor who picks someone sees only that person's times. Names show, never emails."
                      : "The booking page doesn't name the team; the calendar picks who takes each booking."}
                  </p>
                </div>

                <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
                  <div>
                    <Label htmlFor="rr-assign">
                      Assign the lead to the booked team member
                    </Label>
                    <Select
                      id="rr-assign"
                      value={assignLead}
                      onChange={(e) => (setAssignLead(e.target.value), touch())}
                    >
                      <option value="if_unowned">
                        Only if the contact has no owner yet
                      </option>
                      <option value="always">
                        Always (replaces the current owner)
                      </option>
                      <option value="off">
                        Off (only the booking is theirs)
                      </option>
                    </Select>
                    <p className="mt-1 text-xs text-muted">
                      {assignLead === "off"
                        ? "The contact and its deals keep their owners. People who see only their own records won't see the lead."
                        : "They're added to the contact, and become its owner and its open deal's owner, so they see the lead, the deal and the conversations."}
                    </p>
                  </div>
                  {assignLead !== "off" ? (
                    <div>
                      <Label htmlFor="rr-pipeline">Deal to assign</Label>
                      <Select
                        id="rr-pipeline"
                        value={leadPipelineId}
                        onChange={(e) => (
                          setLeadPipelineId(e.target.value),
                          touch()
                        )}
                      >
                        <option value="">Open deals on any pipeline</option>
                        {pipelines.map((p) => (
                          <option key={p.id} value={p.id}>
                            Open deal on {p.name}
                          </option>
                        ))}
                      </Select>
                      <p className="mt-1 text-xs text-muted">
                        A deal an automation adds after the booking gets them
                        too.
                      </p>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}

            <ul className="divide-y divide-line rounded-xl border border-line">
              {members.length === 0 ? (
                <li className="px-4 py-3 text-muted">
                  No one yet. Add team members below.
                </li>
              ) : null}
              {members.map((m) => (
                <li key={m.userId} className="space-y-3 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <Users className="size-4 text-muted" />
                    <span className="min-w-0 flex-1 font-medium text-ink">
                      {m.name}
                    </span>
                    {kind === "round_robin" ? (
                      <label className="flex items-center gap-1.5 text-xs text-muted">
                        Priority
                        <Select
                          aria-label={`${m.name} priority`}
                          value={m.priority}
                          onChange={(e) =>
                            update(m.userId, {
                              priority: Number(e.target.value),
                            })
                          }
                          className="h-8 w-28 text-xs"
                        >
                          {Object.entries(PRIORITY).map(([v, l]) => (
                            <option key={v} value={v}>
                              {l}
                            </option>
                          ))}
                        </Select>
                      </label>
                    ) : null}
                    <label className="flex items-center gap-1.5 text-xs text-muted">
                      <input
                        type="checkbox"
                        className="accent-brand"
                        checked={m.weeklyHours !== null}
                        onChange={(e) =>
                          update(m.userId, {
                            weeklyHours: e.target.checked
                              ? structuredClone(calendarHours)
                              : null,
                          })
                        }
                      />
                      Own hours
                    </label>
                    <button
                      type="button"
                      aria-label={`Remove ${m.name}`}
                      onClick={() => (
                        setMembers((l) =>
                          l.filter((x) => x.userId !== m.userId),
                        ),
                        touch()
                      )}
                      className="rounded p-1 text-muted hover:text-danger"
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </div>
                  {m.weeklyHours ? (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      {WEEKDAYS.map((d) => {
                        const r = m.weeklyHours![d]?.[0];
                        return (
                          <div key={d} className="flex items-center gap-1.5">
                            <label className="flex w-14 items-center gap-1 text-xs text-ink">
                              <input
                                type="checkbox"
                                className="accent-brand"
                                checked={!!r}
                                aria-label={`${m.name} works ${DAY[d]}`}
                                onChange={(e) =>
                                  update(m.userId, {
                                    weeklyHours: {
                                      ...m.weeklyHours,
                                      [d]: e.target.checked
                                        ? [{ start: "10:00", end: "18:00" }]
                                        : [],
                                    },
                                  })
                                }
                              />
                              {DAY[d]}
                            </label>
                            {r ? (
                              <>
                                <Input
                                  type="time"
                                  value={r.start}
                                  aria-label={`${m.name} ${DAY[d]} from`}
                                  className="h-8 w-28 shrink-0 px-1.5 text-xs"
                                  onChange={(e) =>
                                    update(m.userId, {
                                      weeklyHours: {
                                        ...m.weeklyHours,
                                        [d]: [{ ...r, start: e.target.value }],
                                      },
                                    })
                                  }
                                />
                                <Input
                                  type="time"
                                  value={r.end}
                                  aria-label={`${m.name} ${DAY[d]} until`}
                                  className="h-8 w-28 shrink-0 px-1.5 text-xs"
                                  onChange={(e) =>
                                    update(m.userId, {
                                      weeklyHours: {
                                        ...m.weeklyHours,
                                        [d]: [{ ...r, end: e.target.value }],
                                      },
                                    })
                                  }
                                />
                              </>
                            ) : (
                              <span className="text-xs text-muted">Off</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>

            {available.length ? (
              <div className="max-w-sm">
                <Label htmlFor="rr-add">Add a team member</Label>
                <Select
                  id="rr-add"
                  value=""
                  onChange={(e) => {
                    const c = candidates.find(
                      (x) => x.userId === e.target.value,
                    );
                    if (!c) return;
                    setMembers((l) => [
                      ...l,
                      {
                        userId: c.userId,
                        name: c.name,
                        priority: 2,
                        weeklyHours: null,
                      },
                    ]);
                    touch();
                  }}
                >
                  <option value="">Choose…</option>
                  {available.map((c) => (
                    <option key={c.userId} value={c.userId}>
                      {c.name}
                      {c.email && c.email !== c.name ? ` (${c.email})` : ""}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <p className="text-xs text-muted">
                Everyone on this client&apos;s team and the agency team is
                added. Invite more people under Team.
              </p>
            )}
          </>
        ) : null}
      </CardBody>
    </Card>
  );
}
