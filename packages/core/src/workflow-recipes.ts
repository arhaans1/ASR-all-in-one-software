import { NOTIFY_WHATSAPP_DEFAULTS, type ExitGoal, type WorkflowStep, type WorkflowTrigger } from "./workflow-schema";

/**
 * Ready-made automations (GHL's "workflow recipes", docs/AUTOMATIONS-MCP.md "Recipes"): picked in the New workflow
 * dialog, they fill in the trigger, steps and exit goals of the new (draft) workflow. Everything stays editable;
 * nothing is sent until the team turns the workflow on. Emails go from the account's own email and use merge fields.
 */
export type WorkflowRecipe = {
  key: string;
  name: string;
  description: string;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
  exitOn: ExitGoal[];
};

const email = (id: string, subject: string, body: string): WorkflowStep => ({ id, type: "send_email", subject, body });
const wait = (id: string, amount: number, unit: "minutes" | "hours" | "days"): WorkflowStep => ({ id, type: "wait", amount, unit });
const task = (id: string, title: string, body = ""): WorkflowStep => ({ id, type: "create_task", title, body, dueAmount: 1, dueUnit: "days", assignTo: "owner", userId: "" });
const notify = (id: string, subject: string, body: string): WorkflowStep => ({ id, type: "notify_team", to: "admins", userIds: [], emails: "", channel: "email", ...NOTIFY_WHATSAPP_DEFAULTS, includeLead: false, subject, body });
const review = (id: string): WorkflowStep => ({ id, type: "request_review", channel: "email" });

export const WORKFLOW_RECIPES: WorkflowRecipe[] = [
  {
    key: "new_lead",
    name: "New lead follow-up",
    description: "When someone fills in a form: a welcome email, an alert to the team, and a call task the next day.",
    trigger: { type: "form_submitted", formId: null, formIds: [] },
    steps: [
      email("r1", "Thanks, {{contact.first_name | there}}!", "Hi {{contact.first_name | there}},\n\nThanks for getting in touch with {{location.name}}. We'll get back to you shortly.\n\nTalk soon,\n{{location.name}}"),
      notify("r2", "New lead: {{contact.name}}", "{{contact.name}} ({{contact.email}}, {{contact.phone}}) just filled in a form."),
      wait("r3", 1, "days"),
      task("r4", "Call {{contact.name}}", "New lead from a form. Check they got what they needed."),
    ],
    exitOn: [{ type: "appointment_booked" }, { type: "order_paid" }],
  },
  {
    key: "review_after_appointment",
    name: "Review after an appointment",
    description: "When an appointment is marked as showed: wait two hours, then ask for a review by email.",
    trigger: { type: "appointment_completed", calendarId: null, calendarIds: [] },
    steps: [wait("r1", 2, "hours"), review("r2")],
    exitOn: [],
  },
  {
    key: "after_purchase",
    name: "Thank you after a purchase",
    description: "When an order is paid: a thank-you email, a check-in after 3 days and a review request a week later.",
    trigger: { type: "order_paid", productId: null, productIds: [] },
    steps: [
      email("r1", "Thank you for your purchase, {{contact.first_name | there}}", "Hi {{contact.first_name | there}},\n\nThank you for buying from {{location.name}}. If you have any questions, just reply to this email.\n\n{{location.name}}"),
      wait("r2", 3, "days"),
      email("r3", "How is it going, {{contact.first_name | there}}?", "Hi {{contact.first_name | there}},\n\nJust checking in: is everything going well? Reply and tell us if there's anything we can help with.\n\n{{location.name}}"),
      wait("r4", 7, "days"),
      review("r5"),
    ],
    exitOn: [],
  },
  {
    key: "abandoned_checkout",
    name: "Abandoned checkout",
    description: "When someone fills in their details at checkout but doesn't pay: two reminders, stopping once they pay.",
    trigger: { type: "checkout_abandoned", productId: null, productIds: [], minutes: 60 },
    steps: [
      email("r1", "You left something behind, {{contact.first_name | there}}", "Hi {{contact.first_name | there}},\n\nYou were almost done with your order at {{location.name}}. If something went wrong or you have a question, just reply to this email.\n\n{{location.name}}"),
      wait("r2", 1, "days"),
      email("r3", "Still thinking it over?", "Hi {{contact.first_name | there}},\n\nYour order is still waiting for you. Reply to this email if you'd like a hand.\n\n{{location.name}}"),
    ],
    exitOn: [{ type: "order_paid" }],
  },
  {
    key: "no_show",
    name: "Missed appointment",
    description: "When an appointment is marked as a no-show: an email to book again, and a task to follow up.",
    trigger: { type: "appointment_no_show", calendarId: null, calendarIds: [] },
    steps: [
      email("r1", "We missed you, {{contact.first_name | there}}", "Hi {{contact.first_name | there}},\n\nWe missed you at your appointment with {{location.name}}. Reply to this email and we'll find a new time that suits you.\n\n{{location.name}}"),
      wait("r2", 1, "days"),
      task("r3", "Follow up with {{contact.name}} (missed appointment)"),
    ],
    exitOn: [{ type: "appointment_booked" }],
  },
  {
    key: "payment_failed",
    name: "Failed subscription payment",
    description: "When a subscription payment fails: an email to the customer and an alert to the team.",
    trigger: { type: "subscription_payment_failed", productId: null, productIds: [] },
    steps: [
      email("r1", "Your payment didn't go through", "Hi {{contact.first_name | there}},\n\nYour latest payment to {{location.name}} didn't go through. Please check your card or UPI mandate, or reply to this email and we'll help.\n\n{{location.name}}"),
      notify("r2", "Payment failed: {{contact.name}}", "A subscription payment from {{contact.name}} ({{contact.email}}) failed."),
    ],
    exitOn: [],
  },
  {
    key: "course_completed",
    name: "Course completed",
    description: "When a student finishes a course: a congratulations email, then a review request two days later.",
    trigger: { type: "course_completed", courseId: null },
    steps: [
      email("r1", "Congratulations, {{contact.first_name | there}}!", "Hi {{contact.first_name | there}},\n\nYou finished the course. Well done! We'd love to hear what you thought.\n\n{{location.name}}"),
      wait("r2", 2, "days"),
      review("r3"),
    ],
    exitOn: [],
  },
  {
    key: "visited_sales_page",
    name: "Visited the sales page",
    description: "When a known contact opens a page (choose your sales page): a nudge an hour later, unless they buy.",
    trigger: { type: "page_visited", pageId: null },
    steps: [
      wait("r1", 1, "hours"),
      email("r2", "Any questions, {{contact.first_name | there}}?", "Hi {{contact.first_name | there}},\n\nWe saw you were looking at our offer. If you have any questions before you decide, just reply to this email.\n\n{{location.name}}"),
    ],
    exitOn: [{ type: "order_paid" }],
  },
];

export const workflowRecipe = (key: string | null | undefined) => (key ? WORKFLOW_RECIPES.find((r) => r.key === key) ?? null : null);
