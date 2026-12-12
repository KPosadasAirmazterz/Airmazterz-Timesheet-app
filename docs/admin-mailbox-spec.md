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

A project with an empty `owner_id` has no admin in charge, so nobody sees its items until an admin uses the existing **Save owner** button. Those items are still kept, keyed to the project, and they show up for the owner once one is saved.

## What still has to be added

There is no mailbox table and no mailbox screen. Building this later means a place to store the items above, a dashboard **Mailbox** button that lists only the signed-in admin's projects, and a write at flag time and at **Fix hours** time. **Fix hours** itself is not on main yet.
