---
title: My board, team chat and projects
summary: Your agency team's own workspace: a personal task board for each person, a team-only chat and quick notes for every client, and one Projects page with every client's project.
area: team_workspace
position: 130
---

Three agency menu items help your team run client work day to day. None of them is visible to clients.

- **My board** (`/agency/<your agency>/board`): your personal to-do board, with tasks colleagues hand you and the project
  tasks assigned to you.
- **Team chat** (`/agency/<your agency>/chat`): a team-only chat and quick notes for each client account.
- **Projects** (`/agency/<your agency>/projects`): every client's project in one place, with its stage, what it's
  waiting on and what's due next.

## Who can use it

- **My board** and **Team chat** are open to everyone on your agency team. No plan feature is needed.
- Your board is private: only you and the agency owners see it. Agency owners can open anyone's board.
- **Projects** lists projects from client accounts where you have the Projects module. Creating a project or changing
  its tasks needs the **Edit projects** permission in that client account (agency owners, admins, managers and staff
  have it by default). See [Agency team and roles](/help/agency-team-and-roles).

## My board

Your board has three columns: **To do**, **Doing** and **Done**. Each card shows the task, its client (if any), its due
date (in red once it's overdue) and "from <name>" when a colleague put it there.

### Project tasks on your board

When someone assigns you a team task on a client's project, it lands in your **To do** as a card, with the client, the
project and the phase ("assigned by <name>"). It works for everyone on the team.

- Drag it to **Doing** while you work on it. Doing is only on your board; the project still shows it as not done.
- Drag it to **Done** and the task is ticked on the project ("Ticked on the project."). Drag it back out of Done and it's
  unticked. A task that waits for another one can't be ticked until that one is done.
- If someone ticks or unticks it on the project, or renames it, your card follows.
- Open the card and pick a colleague under **Board** to reassign the task to them.
- A project card has no Delete. Click **Unassign me** instead: the task goes back to unassigned on its project and the
  card leaves your board.
- Click **Open project** in the card to go to the project.

### Keep Done tidy

The **Done** column shows tasks done in the last 10 days. After that they move to **Previous done** at the bottom of
the board on their own.

- **Archive** at the top of Done moves every done task to Previous done now. Open a done task and click **Archive** to
  move just that one.
- Open **Previous done** to see older finished tasks, newest first, 20 at a time (**Load more**). **Reopen** puts one
  back in To do (a project task is unticked on its project).

### Add a task

1. Click **Add task**.
2. Fill in:
   - **Task** (required, up to 300 characters), for example "Edit the VSL script".
   - **Notes** (optional, up to 5,000 characters).
   - **Due** (optional): a date.
   - **Client** (optional): one of your client accounts, or **None**.
   - **Status**: **To do**, **Doing** or **Done**.
   - **Put it on**: your own board (you're marked "(me)") or a colleague's board.
3. Click **Add task**.

If you pick a colleague, the task goes straight onto their board ("Added to <name>'s board.").

### Move, edit, hand over or delete a task

- **Move:** drag a card to another column. You can also open the task and change its **Status** (useful on a keyboard or
  screen reader). Tasks moved to **Done** are crossed out.
- **Edit:** click the card, change the fields, then **Save**.
- **Hand it to a colleague:** open the task and pick them under **Board**. "It moves to their board when you save."
  Click **Save**. It leaves your board.
- **Delete:** open the task, click **Delete** and confirm. This can't be undone. (Project tasks are unassigned
  instead; see above.)

### See a team member's board (agency owners)

Agency owners see a **Whose board** list at the top. Pick a person to see their board ("You're viewing a team member's
board as an agency owner."). You can add, move and edit tasks there too.

## Team chat and quick notes

**Team chat** lists every client account on the left with its latest message, the time, and a count of messages you
haven't read. Accounts with recent messages come first. Pick one to open it. It has two tabs: **Chat** and **Quick
notes**.

### Chat about a client

1. Pick the client on the left.
2. Type in **Message your team…** (up to 5,000 characters).
3. Click send, or press Ctrl+Enter.

Your messages show on the right, colleagues' on the left with their name and time. New messages from colleagues appear
every 15 seconds while the tab is open, and the unread count clears once you've opened the chat. The last 200 messages
are shown.

### Keep quick notes about a client

Quick notes are for things the team should remember about a client: logins, preferences, links.

1. Pick the client and open **Quick notes**.
2. Click **New note**.
3. Type a title and the note (up to 50,000 characters).

Notes save on their own a second after you stop typing ("Saving…", then "Saved"). The list shows who last changed each
note and when. A note without a title is called "Untitled note". To delete one, click the bin icon and confirm: your
team can't get it back.

## Projects

**Projects** shows every client's project. At the top: **Active projects**, **In onboarding**, **Pending client
approval** and **Overdue** (a phase is past its due date).

### Choose a view

- **Table** (default): one row per project with **Client · project**, **Stage** (and current phase), **Progress**,
  **Waiting on client** (how many client tasks are open), **Next due** and **Manager**. Overdue projects come first. Use
  the tabs **Active**, **Launched**, **On hold**, **Closed**, **Archived** and **All** (All leaves out archived ones).
- **Board**: one column per status. Drag a card to another column to change its status. Archived projects are only in
  the table's **Archived** tab.
- **Operator**: a list on the left and the opened project on the right. Switch between **My clients** (projects you
  manage or where a task is assigned to you) and **Everyone's** (all active projects).

Filters: **Managed by me** shows only projects where you're the project manager, and the assignee filter shows projects
where a person has tasks.

Statuses: **Onboarding**, **In progress**, **Pending approval**, **Ready to launch**, **Launched**, **On hold**,
**Closed** and **Archived**.

### Open a project

Click a client's name (or pick it in the Operator view). A panel shows:

- the stage, **Progress** (percent and tasks done), **Manager** and **Next due** (or **Overdue**, or **Send for
  approval by**);
- **Next steps for the team**: the next open team tasks and who they're assigned to;
- **Waiting on the client**: client tasks still open;
- links to the **Drive folder**, **Assets folder** and **Onboarding worksheet**, if set;
- **Tasks**: the project board, where you can tick tasks, add and rename phases and tasks, and assign people.

Click **Open full project** to go to the project inside the client account.

### Create a project

1. Click **New project**.
2. Pick the **Client account**.
3. Fill in:
   - **Project name** (required), for example "Free Webinar Funnel".
   - **Start from**: a template (Free Webinar, Paid Webinar, VSL Call Booking, Paid VSL Call Booking, Long-form Call
     Booking, CAM or Lead Magnet Funnel, each showing how many tasks it has), or **Empty board**.
   - **Status** (default **Onboarding**) and **Project manager** (you by default, or **Nobody yet**).
   - **Links the client sees**: **Drive folder**, **Assets folder**, **Start Here video** and **Onboarding worksheet**.
4. Click **Create project**.

You land on the new project inside the client account. You can change everything afterwards. For a client's main
project, you can also launch it from the account's **Project overview**. See [Client onboarding and
projects](/help/client-onboarding-and-projects).

## How it connects

- Project tasks assigned to a person appear on their **My board** in To do, and moving them to Done ticks them on the
  project.
- [Client onboarding and projects](/help/client-onboarding-and-projects): the project inside a client account, what the
  client sees, and onboarding.
- [Client delivery](/help/client-delivery): funnel types and their task templates.
- [Agency team and roles](/help/agency-team-and-roles): who's on your team and their permissions.

## Use it from AI apps (MCP)

- `get_team_board`: a team member's board (to do, doing, done) plus project tasks assigned to them. Your own by default;
  agency owners can ask for anyone's.
- `add_team_task`: adds a task to your board or a colleague's.
- `update_team_task`: moves a task to doing or done, renames it, or changes notes or due date.
- `hand_team_task`: moves a task to a colleague's board.
- `list_team_chats`: every client account with its latest team message and your unread count.
- `get_team_chat`: the team chat about a client account (marks it read).
- `post_team_chat`: posts in the team chat about a client account.
- `list_team_notes` and `save_team_note`: read, add or replace quick notes about a client account.
- `list_projects`: projects with status, progress and next steps, for one client or the whole agency.
- `get_project`, `create_project`, `launch_project`, `set_project_status`, `edit_project_board`, `save_project_notes`:
  read, create and change projects.

## Troubleshooting

- **"Give the task a name"** The **Task** field is empty.
- **"That task isn't on a board you can change."** The task is on someone else's board (or was deleted). Only the
  board's owner and agency owners can change it.
- **"That person isn't in your agency."** or **"You can only add tasks for people in your agency."** Pick someone from
  your agency team.
- **"Write a message"** The message is empty.
- **"That note isn't here any more."** A colleague deleted it. Refresh the page.
- **"Pick a client account."** Choose a client account in **New project**.
- **I don't see New project.** You have no client accounts yet. Create one in [Client accounts](/help/client-accounts).
- **A project is missing from the list.** Check the status tab (archived projects are only under **Archived**), clear
  **Managed by me** and the assignee filter, and check you have the Projects module in that client account.
