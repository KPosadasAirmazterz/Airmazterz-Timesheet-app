# Admin design rule

Admins do not use developer tools, a command line, or a terminal.

Every admin action is a plain button with a plain-English label on an admin screen. That includes punch corrections, hour edits, crew assignments, project names, and approvals. A non-technical admin can use the button without instructions.

The hour correction is the **Fix hours** button on the week review. The admin types a reason, clicks **Fix hours**, then clicks **Confirm**. The button calls the normal admin route `/api/admin/punches/:id/correct`. It does not call `/api/agent/commands`. That route runs the existing `punch.correct` logic.

Turning off a phone's fingerprint or face login is the **Revoke this phone** button on the Phones tab of `/admin`. The button calls `/api/admin/passkeys/:id/revoke`.

Adding an admin, or resetting an admin password, is the **Admins** tab of `/admin`. **Add admin** needs a display name and a username. **Create set-password link** makes a one-time link that expires in 72 hours. The other admin opens that link and chooses a password. Nobody types or emails a password for them.

In-house foreman approval is the **Approve** button on that same week review, and only for those sheets.

A company foreman is added with **Add foreman** and removed with **Remove** on that company's card. He then signs in at `/portal` with the company username, his name, and his PIN. The main company login uses the company PIN, can view every submitted timesheet for that company, and can Approve or Flag with the company PIN. A foreman still uses his own PIN and can Approve or Flag only his own crew.

A company is archived with **Archive** at the bottom of that company's card. One confirmation names the company. The button calls `/api/admin/companies/:id/archive`. The **Archived** button on the Companies tab lists archived companies, and **Unarchive** calls `/api/admin/companies/:id/unarchive`.

A company is permanently removed with **Delete company** at the bottom of that company's card. The first confirmation names the company. The second confirmation is **Permanently delete**. The button calls `/api/admin/companies/:id/delete`.
