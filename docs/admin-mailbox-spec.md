# Admin mailbox

Admins get an in-app mailbox on the dashboard. This note is the spec only. It does not add the mailbox, a table, or a screen.

## Plain buttons

The plain-button admin design rule is not on main. It is written in `docs/admin-design-rule.md` on the follow-up branch. This mailbox follows that rule.

Admins do not use developer tools, a command line, or a terminal. The mailbox is a plain button with a plain-English label on the dashboard, such as **Mailbox**. Opening an item is a plain button too. A non-technical admin can use it without instructions.

## When an item is added

A new item is written at the moment either of these happens:

- A company foreman uses **Flag a problem** on the company portal for a week.
- The office uses **Fix hours** on a week (an office hours edit).

Each item shows:

- the worker
- the project
- the week
- who did it (the company that flagged the week, or the admin who fixed the hours)
- the note from **Flag a problem**, or the reason from **Fix hours**
- when it happened

The item stays in the mailbox after the worker signs again. Today's flag row does not: `timesheet_flags` is one row per worker, project, and week, and that row is removed when the worker submits the week again. The punch field `correction_reason` stays on the punch and is not an inbox. Neither of those is the mailbox.

## Who sees it

An item is for one project. Only the admin in charge of that project sees that project's flags and hour edits. Other admins do not.

The field that exists today is `projects.owner_id`. It is a text id of an admin in `employees`, added as a nullable column, with the index `projects_owner`. The job-site editor already has an **Owner** choice and a **Save owner** button, which calls `POST /api/admin/projects/:id/owner`. New projects are created with an owner. Older job sites can still have an empty `owner_id`.

No new owner column is needed. The mailbox filters on the current `projects.owner_id`. If that owner changes, the new owner sees the project's items and the previous owner does not. The item still records who flagged the week or fixed the hours. That person is not the filter.

`companies.owner_id` is a different field. Every company has one, and it is required. It is not the mailbox filter. A company owner does not see a project's mail unless that same admin is also `projects.owner_id`.

A job with an empty `projects.owner_id` has no owner. Nothing fills that field in. A flag or an hours edit does not write a default owner, and it does not copy the company owner onto the job.

Mail for that unowned job goes to Patrick Mireles, the admin with username `p.mireles`. The fallback is that username on `employees.username` (the same case-insensitive username the app already uses). There is no settings table and no mailbox setting, so the name is not stored anywhere else. Renaming the account would make this lookup miss until the username in this note is changed.

`p.mireles` receives the item only when that row exists, the role is admin, and the account is active. If the account is missing or disabled, the item is still stored on the project and no other admin receives it. It shows in that mailbox if the account is later created or turned back on. Once an owner is saved on the job, the current `projects.owner_id` rule applies and the fallback stops for that job.

## What still has to be added

There is no mailbox table and no mailbox screen. Building this later means a place to store the items above, a dashboard **Mailbox** button, and a write at flag time and at **Fix hours** time. The button lists the signed-in admin's projects. It also lists unowned jobs when that admin is the active `p.mireles` account. **Fix hours** itself is not on main yet.
