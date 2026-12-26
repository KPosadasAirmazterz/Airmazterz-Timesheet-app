# Airmazterz Weekly Timesheet

Phone-first weekly timesheet for Airmazterz field crews. This is phase one: crew sign-in, clock in and clock out with GPS, and submitting one employee's week. There is no connection to the old app at `https://airmazterz-timesheet.pplx.app/`. Admins review a week on the main page and open `/admin` for who is clocked in, companies, and the activity log.

A fresh database has no employees and no projects. Create them with the local command below before anyone can log in.

## Run locally

Requires Node.js 22 or newer.

```bash
npm install
npm start
```

Open `http://localhost:3000`. The server listens on port 3000 unless `PORT` is set.

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port. Default `3000`. |
| `DB_PATH` | SQLite file. Default `data/airmazterz.sqlite` (not committed). |
| `UPLOAD_DIR` | Company documents and worker ID files. Default is an `uploads` folder next to the SQLite file (`data/uploads` locally). A database at `/data/airmazterz.sqlite` keeps files in `/data/uploads` on that same disk. |
| `APP_ORIGIN` | Comma-separated browser origins allowed to call the API. When unset, only the site serving the app is allowed. Also used as the passkey origin when `WEBAUTHN_ORIGINS` is unset. |
| `TRUST_PROXY` | Set to `1` only behind a reverse proxy you control, so lockouts use the crew member's address instead of the proxy. On Railway this also lets passkeys see `https` when `WEBAUTHN_ORIGINS` is unset. |
| `WEBAUTHN_RP_ID` | Passkey relying party id: the site hostname, with no scheme and no port (`localhost` or the Railway domain). When unset, the request host is used. |
| `WEBAUTHN_ORIGINS` | Comma-separated passkey origins, for example `https://your-app.up.railway.app`. When unset, `APP_ORIGIN` is used, then the request origin. |
| `WEBAUTHN_RP_NAME` | Name shown by the phone in the fingerprint prompt. Default `Airmazterz`. |
| `AIRMAZTERZ_PIN` | PIN for `create-employee` when you would rather not put it on the command line. |
| `FIELD_ENCRYPTION_KEY` | 32-byte key, as 64 hex characters or standard base64. Required to save or open new-hire paperwork. The server will not store a Social Security number, bank account number, or ID number without it. |

`data/` is gitignored. Do not commit the database or uploaded documents. The database holds password hashes, session records, GPS coordinates, and encrypted new-hire paperwork.

## New-hire paperwork

`/apply` collects the employment application, references, and an emergency contact. It does not ask for a Social Security number or a bank account. After the office offers the job, an admin uses **Send new-hire packet** on the applicant. That makes a one-time link, good for 7 days, with no account. The link opens the 1099 / W-9 contractor form, Form I-9 Section 1, direct deposit, and a typed signature. The server stamps the date and time. The Social Security number, ITIN, or EIN on the 1099 / W-9 is optional. A blank number does not block the next step or submit. Section 2 of Form I-9, the document review, is not on this form.

If a Social Security number, ITIN, or EIN is entered, it is encrypted with `FIELD_ENCRYPTION_KEY`, along with dates of birth, bank routing and account numbers, and I-9 ID numbers. Admins open the packet from the applicant, or from **New-hire packet** on that worker's week review. Full numbers stay masked until the admin uses **Show Social Security number, ITIN, or EIN** (or the same kind of button for the other numbers). Each open and each show is written to the activity log, without the number itself. An older packet that stored Form W-4 still opens.

On a completed packet, **Approve and add to roster** creates an active worker, gives that worker a random PIN, and links this packet. The tax number is not copied onto the worker. Trade, phone, email, and pay method stay on the application and the packet. The same step can assign an existing company and a job site for that company. The applicant is marked hired and cannot be approved again.

The acknowledgement sentences on the form are placeholders. A lawyer or Patrick has to replace them before a real hire. The app does not delete these records on a schedule.

## Create employees and projects

```bash
node server/cli.js create-employee --username jordan.lee --name "Jordan Lee" --pin 246810
node server/cli.js create-admin --username office.admin --name "Office Admin" --password "correct-horse"
node server/cli.js create-admin-invite office.admin
node server/cli.js create-company --name "North Client" --owner office.admin --contact "Pat Lee" --phone "214-555-0100" --city Dallas --address "100 Main St"
node server/cli.js create-project --name "Warehouse" --owner office.admin --company "North Client"
node server/cli.js list-employees
node server/cli.js list-projects
node server/cli.js list-companies
node server/cli.js login-attempts
```

Employee PINs are 6 to 8 digits. They are stored with bcrypt (cost 12). The command does not print the PIN back.

An admin uses a password of at least 10 characters that includes a letter, then sees a read-only week review of real punches. Crew accounts cannot open that screen or `/admin`. An admin changes that password on the Password tab of `/admin`. The Admins tab lists active admins, adds an admin with a display name and username, and makes a one-time set-password link that expires in 72 hours. The new admin opens `/admin/setup/…` and chooses a password. The database stores only a SHA-256 hash of that link. `create-admin-invite` prints the same kind of link once.

Other commands: `deactivate-employee`, `delete-employee`, `delete-project`, `update-company`, `assign-project`, `set-company-owner`, `set-project-owner`, `admin-audit`, and `--help`. Deactivate cancels that person's sessions. `delete-employee` and `delete-project` do the same kind of retirement: the person or job site becomes inactive, and every punch and signed timesheet stays. An inactive job site leaves the crew project list and remains in the admin history.

New projects need `--owner` (an admin username). `--company` is optional. Existing projects have no company until you assign one; the dashboard lists those under Unassigned.

```bash
node server/cli.js assign-project --project "Warehouse" --company "North Client"
node server/cli.js assign-project --project "Warehouse" --company Unassigned
node server/cli.js set-project-owner --project "Warehouse" --owner office.admin
node server/cli.js set-company-owner --company "North Client" --owner office.admin
node server/cli.js update-company --name "North Client" --city "Fort Worth" --phone "214-555-0199"
node server/cli.js admin-audit --limit 50
```

Company names are unique ignoring case. `Unassigned` is reserved. Deactivating someone does not remove companies they own. These writes, including the older employee and project commands, are recorded in an append-only admin activity log.

## Admin dashboard

A logged-in admin can open `/admin`. Someone who is not signed in uses the admin sign-in on that page (name and password, or fingerprint or face). A crew session is sent back to the crew page. On a computer the admin menu is a left sidebar. On a phone it opens from the menu button. The page has these items:

- **Out now** — open punches, grouped by company and then job site, with the clock-in in that job site's local time, hours so far, a Google Maps link (or “no location”), and a flag when a shift has been open more than 12 hours. It refreshes every 60 seconds.
- **Companies** — create and edit companies, move job sites, reassign the owning admin, add or remove foremen, and upload signed documents. Each foreman is a name and a PIN, saved with **Add foreman** and removed with **Remove**. The company PIN stays on the same card. The main company login can sign in, view the queue, and Approve or Flag with the company PIN. A named foreman signs in with his own PIN and can Approve or Flag only his own crew. Each company lists the file name, the upload time in Central Time, and who uploaded it. Open and Download use the admin session. PDF, images, Word, and Excel are allowed, up to 15 MB. Files are stored under a server-generated name in `UPLOAD_DIR`. Deleting an attachment is not available. On **New company** and when editing a company, **Upload proposal** reads a PDF or Word (.docx) file up to 15 MB and fills the company name, contact, phone, a bill rate for each labeled trade, and the overtime terms when those words are in the file. Highlighted fields show the line they came from. Nothing is stored until **Save**. A scan with no text leaves new-company fields blank and leaves an existing company unchanged. Each save adds that file. Older proposals stay. The company card lists them newest first, with the file name, the upload time in Central Time, and **Open proposal**, **Download proposal**, and **Remove proposal**. Remove asks for confirmation. The upload, the save, and the removal are written to the activity log. Only an admin can open a proposal. **Archive** at the bottom of the card hides a company after one confirmation. Archived companies leave the main Companies list and the assignment pickers. Partner login and foreman login stop until **Unarchive**. Timesheets, invoices, crew, sites, and documents stay. The **Archived** button on the Companies tab lists archived companies. **Delete company** at the bottom of the card permanently removes a company after two confirmations. Partner login, foremen, bill rates, proposals, and uploaded files go with it. Workers stay on the roster and are unassigned. Job sites with no hours are deleted. Job sites with punches or timesheets stay as unassigned so the hours remain. The activity log records the delete.
- **Roster** — the Workers list is first. Search by name, trade, or company, and filter by status or company. **+ Add employee** opens a separate form. **Add employee** needs only a name. Username, PIN, company, pay rate, contact, 1099 / W-9, and emergency contact can stay blank. A blank username is made from the name. A blank PIN is a random PIN, and whatever is in the PIN box when saved is the PIN. An entered Social Security number, ITIN, or EIN is encrypted and stays behind **Show TIN**. Each worker profile has that worker's office note. Admins can read and edit it. Crew cannot see or submit notes. Append-only profile notes stay on this tab too.
- **Activity Log** — the append-only log, newest first.
- **Password** — change the signed-in admin's password. The current password is required. Five wrong tries lock the account the same way login does. The new password follows the admin rule, must be different from the current one, and must be typed twice. This browser stays signed in. Other sessions are signed out. The activity log records the change and does not store the password.
- **Admins** — list active admins by display name, username, and status. **Create set-password link** makes a one-time link for that admin. A new link cancels any unused link for the same admin. **Add admin** needs a display name and a username, then shows the new admin's set-password link. The link expires in 72 hours. **Copy link** copies the full URL.
- **Phones** — fingerprint and face login for each worker and each admin. **Revoke this phone** turns off one device. The name and PIN, or the admin password, still work. The activity log records the revoke and does not store the key.

Mine is the default and shows companies and job sites owned by the signed-in admin. All shows every company. Ownership is for organizing that list. It does not hide data from other admins, and every admin can change any company or job site.

A worker's uploaded IDs and documents appear on that worker's Worker Profile, with the document type, the Central Time upload time, and View and Download. Only an admin can open them from there. Each upload is written to the activity log. Files use a server-generated name in `UPLOAD_DIR`, outside the public site. PDF, images, Word, and Excel are allowed, up to 15 MB, checked by content type, extension, and file signature. There is no delete.

Do not reuse example PINs for a real crew.

## What the crew sees

1. Open `/` and stay on **Existing Employee**. Log in with a username and PIN. The screen does not list names. After that, **Turn on fingerprint or face login for this phone** saves this phone. Next time, **Sign in with fingerprint or face** works, and the name and PIN still work. The same page also has **New Employee**, **Partner**, and **Administration** tabs. Direct links to `/apply`, `/portal`, and `/admin` still work. `/admin` has the same fingerprint or face choice for an admin password.
2. The week starts on the current week. The office assigns the project and the foreman.
3. Clock in and clock out. Each one asks for GPS and saves the result with that punch. The week view lists those punches with a map preview and an on-site or off-site flag. The worker does not see the raw latitude or longitude.
4. Review Saturday–Friday hours, regular time, overtime, and the total. Those numbers are calculated on the server from closed punches. Weeks before Saturday, December 12, 2026 stay Monday–Sunday.
5. Submit the week. The crew screen has no notes field. The worker does not type the foreman's name or a date. The company can sign later at `/portal` with the company username and company PIN, or a foreman can sign with the company username, his own name, and his own PIN. The server sets the date. After a partner logs in with the PIN the office provided, the Partner Dashboard opens first. It shows who is on site, the work site street address from clock-in GPS, and workers grouped by trade. GPS coordinates stay off that page. Bill rates stay off that page. Each worker row has an arrow in the top-right corner. Clicking the arrow or the name opens a dropdown under that row with the person's trade, phone number, clock-in status, this week's hours on the company's sites with each day's clock-in and clock-out times, a map preview of each captured clock-in and clock-out, an on-site or off-site flag against the company geofence, and recent timesheets. Clicking again closes it. GPS coordinates stay off that page. Internal pay rates stay off that page. A named foreman sees the same dropdown for his own crew only. The timesheet approval queue stays below the dashboard. **Change PIN** is in the header. After a partner changes that PIN, the form closes and the dashboard shows **PIN changed.**
6. Open **My documents**, choose a type (Driver's license / State ID, Other ID, Certification / License, or Other), and add an ID or other document. On a phone, the file control can open the camera and can also pick a photo or PDF. The file is stored on that worker's file. A worker sees only their own documents.

Hours land on the job site's local day of the clock-in, including when a shift crosses midnight. Each job site stores a time zone derived from its coordinates, or America/Chicago when the location is unknown. Overtime is the time after 40 hours for that person across every project in the Saturday–Friday week. Weeks before Saturday, December 12, 2026 stay Monday–Sunday. Punches are counted in clock-in order, so hours after the 40th hour are overtime on whichever project those punches belong to. A punch that crosses 40 hours is split. Each timesheet still shows only that project's hours, with that project's share of the weekly regular and overtime. An open punch is not included until clock-out. Submitting the same employee, week, and project twice is rejected.

## When GPS fails

Clock in and clock out each try a high-accuracy fix (12 second timeout), then try once more. A fix from the last two minutes is reused if one exists. Clock in is rejected if there is still no valid GPS. The server reverse-geocodes that clock-in fix into the work site address. If the lookup times out, the stored address is the GPS coordinates. Clock out still saves as **no location** with the reason if GPS fails.

The last fix is kept in memory only. Logout clears it, the session token, and any older punch cache the previous app left in local storage. Punches themselves are not stored in the browser.

## Security

- Passwords and PINs are bcrypt hashes. Sessions are random tokens stored only as a SHA-256 hash. A session lasts 16 hours and is cancelled on logout. A new PIN login or fingerprint login signs out that person's other sessions, the same way a new PIN login already did.
- Admin set-password links are random tokens stored only as a SHA-256 hash. A link lasts 72 hours and works once. Using it saves the new password hash and signs out that admin's other sessions. `/api/admin/admins` requires a signed-in admin. No credential is 401, and a crew session is 403.
- Fingerprint and face login is a passkey (WebAuthn) stored as a credential id, public key, sign count, device label, and created and last-used times. A revoked phone, or a person who has been deactivated, cannot use that passkey. Five bad tries use the same lock as a bad PIN. Set `WEBAUTHN_RP_ID` to the public hostname before a store wrapper ships. The server does not yet host `/.well-known/apple-app-site-association` or `/.well-known/assetlinks.json`; those files need the Apple team id, bundle id, Android package name, and signing certificate, which are not chosen yet. An iOS wrapper needs the Associated Domains entitlement `webcredentials:<rp-id>`. An Android wrapper needs Digital Asset Links relation `delegate_permission/common.get_login_creds` for the same host, or passkeys will not be offered inside the app.
- `/api/me`, `/api/projects`, `/api/week`, `/api/clock`, and `/api/timesheets` require a crew or admin session. `/api/documents` requires a crew session and always uses that session's worker. An admin session on the document routes is 403. `/api/admin/week`, `/api/admin/password`, `/api/admin/employees/:id/documents/:documentId`, and the other `/admin` dashboard APIs require an admin session or an admin API key: no credential is 401, and a crew session is 403. An API key is not a crew login and does not open company-portal routes. There is no public employee registry. Document bytes are not included in those errors.
- `POST /api/apply` is public and limited to 8 tries per address every 15 minutes. `/api/admin/applicants` requires an admin session. An application does not create a login.
- Five wrong attempts lock that username and that client address for 15 minutes. A wrong current password on the admin password change counts as one of those attempts. Failures are stored and can be listed with `login-attempts`.
- API responses are `Cache-Control: no-store`. A browser `Origin` that is not this app is rejected. `Access-Control-Allow-Origin: *` is not used.
- Headers include a content security policy (`script-src 'self'`), `nosniff`, frame denial, a referrer policy, and a geolocation permission policy. HSTS is sent on HTTPS only, so local HTTP is unaffected.

## Agent API

An outside agent, such as Grok Bot, uses an admin API key. An admin creates and revokes keys on the Admin page, under API keys. The command line can still create one. The key is not a crew session and does not work on crew or company-portal routes. It works on `POST /api/agent/commands` and on `/api/admin/*`, as the admin who created it. A session token is rejected on the agent command route.

```bash
node server/cli.js create-agent-token --label "Grok Bot"
node server/cli.js list-agent-tokens
node server/cli.js revoke-agent-token --id <id>
node server/cli.js agent-audit --limit 50
```

`create-agent-token` prints the token once. The database stores only its hash. Creating or revoking a key writes an admin activity entry that records the label and who did it, never the key. The agent audit log records each command with the label, the command, and the arguments, with any PIN replaced by `[redacted]`.

Server-to-server calls omit the Origin header and are allowed. A browser page on another site is rejected. The endpoint allows 60 calls per minute per token.

```bash
curl -s -X POST http://localhost:3000/api/agent/commands \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"command":"employee.create","args":{"username":"jordan.lee","name":"Jordan Lee","pin":"246810"}}'

curl -s -X POST http://localhost:3000/api/agent/commands \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"command":"employee.set_pay_rate","args":{"employee":"jordan.lee","hourlyRate":22.5,"effectiveDate":"2026-12-14"}}'

curl -s -X POST http://localhost:3000/api/agent/commands \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"command":"punch.correct","args":{"punchId":"<punch id>","clockOutAt":"2026-12-09T22:00:00.000Z","reason":"Clock-out was late"}}'
```

Commands are `employee.create`, `employee.update`, `employee.set_pay_rate`, and `punch.correct`. Any other command or extra field is rejected. `punch.correct` keeps the original clock times, leaves GPS as it was, and recalculates hours and weekly overtime. Pay rates are added as history, not overwritten. Do not reuse the example PIN for a real crew.

## Tests

```bash
npm test
```

The tests use temporary databases and delete them afterward.

## Applications

Someone who is not on the crew yet can open the **New Employee** tab on `/`, or go straight to `/apply`. `/apply` is one short form: welcome, the trade they want, a few experience questions, then name, phone, email, city and state, a start date, up to three recent employers, and up to three references. It does not ask for a Social Security number, date of birth, ID number, or bank information.

Submitting checks the answers, stores one row, and shows a thank-you message. The same address can submit 8 times in 15 minutes. A signed-in admin opens **Applicants** for a newest-first list and a read-only detail page. Crew accounts cannot open those APIs. Public submissions and admin views are not written to the activity log. That log records admin changes only.

## Record retention

An admin opens **Records** on the admin screen. **Years** and **Save** set how long personal records are kept. The period is stored in the database and starts at 4 years. Saving writes an activity-log row. Nothing is deleted on a schedule. Patrick or a lawyer should confirm this period.

**Records past retention** lists people whose period has passed. A former worker is counted from the deactivation date. An applicant who was never hired is counted from the application date. Form I-9 is not eligible before the later of 3 years after the hire date or 1 year after the worker left. When the period is under 4 years, the screen warns that the 1099 / W-9 and pay data are normally kept 4 years.

**Delete expired records** asks for **Confirm delete**, then clears personal fields and removes the new-hire packet. Hours, timesheet totals, and pay rates stay. The activity log stores the record ID and the field names, not the values.

## Out of scope for this phase

Editing hours, payroll export, geofencing, offline punch queue, app-store packaging, and deployment. The week review is read-only.

## Decisions to confirm

- From Saturday, December 12, 2026 the week is Saturday–Friday in each job site's local time zone, and the week-ending date is that Friday. Earlier weeks stay Monday–Sunday, and the week-ending date stays that Sunday. The boundary week ending Sunday, December 13, 2026 keeps Monday December 7 through Friday December 11. Saturday December 12 and Sunday December 13 belong to the week ending Friday, December 18.
- Overtime is one 40-hour line per person per week, then split onto projects in clock-in order.
- A client lockout is the IP address. On a shared crew phone, five bad PINs lock that phone for every account for 15 minutes.
- The session is a bearer token in `sessionStorage`, not a cookie, so a later Capacitor wrapper can move it into secure storage. It lasts 16 hours.
- Login itself does not capture GPS. Clock in and clock out do.
