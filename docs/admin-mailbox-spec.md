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

Every active admin sees every flag and every hour fix. The mailbox is the same list for the whole admin team while that team is small. An item is visible as soon as it is written.

Ownership names the responsible admin on the item. It does not decide who can open it.

The field that exists today is `projects.owner_id`. It is a text id of an admin in `employees`, added as a nullable column, with the index `projects_owner`. The job-site editor already has an **Owner** choice and a **Save owner** button, which calls `POST /api/admin/projects/:id/owner`. New projects are created with an owner. Older job sites can still have an empty `owner_id`.

When `projects.owner_id` is set, that admin is responsible. If the owner changes, the new owner becomes responsible. The item still records who flagged the week or fixed the hours. That person is the one who did it, which can be a different person from the responsible admin.

`companies.owner_id` is a different field. Every company has one, and it is required. It does not name the responsible admin. A company owner is responsible only when that same person is also `projects.owner_id`.

A job with an empty `projects.owner_id` has no owner. Nothing fills that field in. A flag or an hours edit does not write a default owner, and it does not copy the company owner onto the job.

For an unowned job, the responsible admin is Patrick Mireles, username `p.mireles`, when that account exists, the role is admin, and the account is active. If that account is missing, is not an admin, or is disabled, the responsible admin is Kevin Posadas, username `k.posadas`, with the same check. Both names are looked up on `employees.username` (the same case-insensitive username the app already uses). There is no settings table and no mailbox setting. Renaming an account would make that lookup miss until the username in this note is changed.

If both accounts are missing or disabled, the item is still in the mailbox for every active admin, and the responsible line is blank. Saving an owner on the job, or having one of those two accounts active, fills in the responsible admin. The fallback stops for a job once `projects.owner_id` is set.

## Future

Owner-only visibility. Turn this on later, when more admins are added and each one controls specific projects. Until that switch, every active admin sees every flag and every hour fix.

## What still has to be added

There is no mailbox table and no mailbox screen. Building this later means a place to store the items above, a dashboard **Mailbox** button, and a write at flag time and at **Fix hours** time. The button lists every flag and every hour fix, and each row names the responsible admin. **Fix hours** itself is not on main yet.
