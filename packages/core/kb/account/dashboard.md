---
title: Dashboard
summary: The home page of a client account. See today's tasks, appointments, unread conversations, open deals, newest contacts and your numbers for the dates you pick, arrange the widgets your way, and reach the Onboarding and Project overview tabs.
area: dashboard
position: 20
---

The **Dashboard** is the first page you see when you open a client account. It shows today's work and the account's key numbers as a set of widgets you can show, hide and reorder. Find it at the top of the menu, or click the account name at the top of the page. Its heading is the account's name with "Today in [account]" under it.

## Who can use it

- Everyone with at least one module in the account sees the Dashboard. If you have no modules yet, you see "Nothing here yet" instead.
- **Each widget follows its module.** For example, you only see **Open deals** if you can open Opportunities, and **Unread conversations** if you can open Conversations.
- Everything is counted **as you**. If you can only see the records assigned to you, the widgets only count your tasks, contacts, deals and conversations.

## The tabs at the top

Depending on your access, the Dashboard has up to three tabs:

| Tab | Who sees it | What it is |
| --- | --- | --- |
| **Dashboard** | Everyone | The widgets described below |
| **Onboarding** | People with the Onboarding or Project overview module | The onboarding form and its checklist. A small count (for example **3/7**) shows how many steps are done |
| **Project overview** | People with the Onboarding or Project overview module | The project's phases and tasks as a list, board or timeline. A lock icon (for the client) or an eye-off icon (for the team) means the client can't open it until onboarding is complete |

If you only have the Dashboard tab, the tab bar isn't shown. The Onboarding and Project overview tabs are explained in [Client onboarding and projects](/help/client-onboarding-and-projects). The Library has its own item in the menu, under **Workspace** (see [Library](/help/library)).

When the account has a project, the page heading also shows the project's name, its status and its project manager.

## The project card

People with Onboarding or Project overview see a project card above the widgets. It shows where things stand, such as "Let's get your project started", "Onboarding in progress", "We're building your project", "We need your approval" or "Project complete", with a button like **Continue onboarding**, **See onboarding** or **Project overview**.

Clients also see an **Updates** list with what changed since their last visit ("New since your last visit", or "You're all caught up"). Opening the Dashboard as the client marks those updates as read. The agency team can look without changing that.

## The widgets

| Widget | Module needed | What it shows | Link |
| --- | --- | --- | --- |
| **Your numbers** | Reporting | New leads, appointments booked, sales and revenue for the dates you pick (the last 30 days at first), with the change against the same number of days before | **Reporting** |
| **My tasks** | Contacts | Your open tasks (given to you): how many are open, due today and overdue, and the next five by due time. Overdue times are shown in red | **All tasks** |
| **Upcoming appointments** | Calendars | Appointments in the next 7 days (not cancelled or waiting for payment): how many, and the next six with the calendar and the person assigned | **Calendars** |
| **Unread conversations** | Conversations | How many conversations are waiting for a reply, and the five latest with their unread count. Each opens in the inbox | **Inbox** |
| **Open deals** | Opportunities | Open deals and their total value, the deals won this calendar month, and each pipeline's open deals and value | **Deals** |
| **Newest contacts** | Contacts | How many contacts were added today, and the five newest with their source ("Added by the team" if none) | **Contacts** |

Click any row to open it: a task or contact opens the contact's page, an appointment opens its contact (or the calendar), a pipeline opens that pipeline's board. Times are shown in the account's time zone (set in [Account settings](/help/account-settings)).

Empty widgets say so, for example "Nothing to do. Tasks given to you show here.", "No appointments in the next 7 days." or "You're all caught up."

## Customize your Dashboard

The layout is yours alone. Your teammates keep their own.

1. Click **Customize** (next to "Today in [account]").
2. In **Customize dashboard**, tick a widget to show it, or untick it to hide it.
3. Use the up and down arrows to change the order.
4. Click **Save**. You see "Dashboard saved."

Good to know:

- Your layout is the **same in every account** you open.
- New widgets added to the product later appear at the end of your list.
- If you hide every widget, the page says **Every widget is hidden**. Use **Customize** to show some again.

## My reports

You can pin your saved custom reports to the Dashboard:

1. Go to **Reporting**, open **Custom reports** and open a saved report.
2. Click **Show on my dashboard**.

Pinned reports appear in a **My reports** section under the widgets, for you only. They're counted again each time you open the Dashboard. Click a report's name to open it in Reporting. Use **Remove from my dashboard** on the report to take it off. A deleted report disappears by itself. You can pin up to 24 reports across all your accounts; the Dashboard shows the ones of the account you're in. See [Reporting](/help/reporting).

## How it connects

- **Tasks** come from contacts' Tasks cards and from automations' **Create task** step. See [Contacts](/help/contacts).
- **Deals** come from [Opportunities](/help/opportunities); **appointments** from [Calendars](/help/calendars); **conversations** from [Conversations](/help/conversations).
- **Your numbers** are the same as the headline numbers in [Reporting](/help/reporting).
- [Goals](/help/goals) track targets like monthly revenue and live in their own page.

## Use it from AI apps (MCP)

There's no Dashboard tool as such, but a connected AI app can get the same information:

- `get_report`: headline numbers for 7, 30 or 90 days, a preset or custom dates (new leads, deals and value won, bookings, payments, messages).
- `list_tasks`: follow-up tasks (for example your open or overdue ones).
- `list_appointments`, `list_conversations`, `list_opportunities`: appointments, inbox and deals.

## FAQ

**Why don't I see some widgets?** You can't open their module, or you hid them. Check **Customize** first; if the widget isn't listed there, ask an admin for access to its module.

**Why do my numbers differ from a colleague's?** Widgets count only the records you're allowed to see. If your access is "Only records assigned to them", you see only yours.

**Does my layout change what others see?** No. Each person's layout is saved separately.

**A pinned report says "This report couldn't be counted."** The report couldn't run (for example, something it counts was removed). Open it in Reporting and save it again, or remove it from your dashboard.
