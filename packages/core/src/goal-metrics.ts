/**
 * What a goal can measure (docs/GOALS.md), safe for the browser. The database checks the same keys
 * (goals_metric_check); each metric is counted from its own table under the viewer's row-level security.
 */
export const GOAL_METRICS = [
  { key: "new_contacts", label: "New contacts", unit: "contacts", money: false, filter: null },
  { key: "form_submissions", label: "Form submissions", unit: "submissions", money: false, filter: "formId" },
  { key: "appointments_booked", label: "Appointments booked", unit: "bookings", money: false, filter: "calendarId" },
  { key: "appointments_completed", label: "Appointments completed", unit: "appointments", money: false, filter: "calendarId" },
  { key: "orders_paid", label: "Sales (paid orders)", unit: "sales", money: false, filter: "productId" },
  { key: "revenue", label: "Revenue", unit: "", money: true, filter: "productId" },
  { key: "deals_won", label: "Deals won", unit: "deals", money: false, filter: "pipelineId" },
  { key: "deal_value_won", label: "Value of deals won", unit: "", money: true, filter: "pipelineId" },
  { key: "webinar_registrations", label: "Webinar registrations", unit: "registrations", money: false, filter: "webinarId" },
] as const;

export type GoalMetric = (typeof GOAL_METRICS)[number]["key"];
export type GoalFilterKey = "productId" | "calendarId" | "pipelineId" | "formId" | "webinarId";
export const GOAL_METRIC_KEYS = GOAL_METRICS.map((m) => m.key) as [GoalMetric, ...GoalMetric[]];

export const GOAL_PERIODS = { week: "This week", month: "This month", quarter: "This quarter", year: "This year", custom: "Dates I choose" } as const;
export type GoalPeriod = keyof typeof GOAL_PERIODS;

export const goalMetric = (key: string) => GOAL_METRICS.find((m) => m.key === key);
