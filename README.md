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
| `APP_ORIGIN` | Comma-separated browser origins allowed to call the API. When unset, only the site serving the app is allowed. |
| `TRUST_PROXY` | Set to `1` only behind a reverse proxy you control, so lockouts use the crew member's address instead of the proxy. |
| `AIRMAZTERZ_PIN` | PIN for `create-employee` when you would rather not put it on the command line. |

`data/` is gitignored. Do not commit the database: it holds password hashes, session records, and GPS coordinates.

## Create employees and projects

```bash
node server/cli.js create-employee --username jordan.lee --name "Jordan Lee" --pin 246810
node server/cli.js create-admin --username office.admin --name "Office Admin" --password "correct-horse"
node server/cli.js create-client --company "North Client" --username north.office --password "correct-horse" --name "North Office"
node server/cli.js create-company --name "North Client" --owner office.admin --contact "Pat Lee" --phone "214-555-0100" --city Dallas --address "100 Main St"
node server/cli.js create-project --name "Warehouse" --owner office.admin --company "North Client"
node server/cli.js list-employees
node server/cli.js list-projects
node server/cli.js list-companies
node server/cli.js login-attempts
```

Employee PINs are 6 to 8 digits. They are stored with bcrypt (cost 12). The command does not print the PIN back.

An admin uses a password of at least 10 characters that includes a letter, then sees a read-only week review of real punches. Crew accounts cannot open that screen or `/admin`. An admin changes that password on the Password tab of `/admin`.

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

A logged-in admin can open `/admin`. Everyone else is sent back to the crew page. The page uses the same login as the timesheet. It has four tabs:

- **Out now** — open punches, grouped by company and then job site, with Central Time clock-in, hours so far, a Google Maps link (or “no location”), and a flag when a shift has been open more than 12 hours. It refreshes every 60 seconds.
- **Companies** — create and edit companies, move job sites, and reassign the owning admin. Each company has an hourly bill rate, and a job site can override it. The same screen lists that company's weekly invoices.
- **Activity Log** — the append-only log, newest first.
- **Password** — change the signed-in admin's password. The current password is required. Five wrong tries lock the account the same way login does. The new password follows the admin rule, must be different from the current one, and must be typed twice. This browser stays signed in. Other sessions are signed out. The activity log records the change and does not store the password.

Mine is the default and shows companies and job sites owned by the signed-in admin. All shows every company. Ownership is for organizing that list. It does not hide data from other admins, and every admin can change any company or job site.

A company bill rate is dollars per hour. A job site can set its own hourly rate; otherwise the company rate is used. There is no flat rate, and invoices never use a worker's pay rate. Overtime on an invoice is 1.5× the bill rate. Generate draft invoices for a Monday–Sunday week (the date snaps to Sunday, Central Time). A draft can be marked Ready only when the stored hours still match the punches, every timesheet for that company and week is submitted and foreman-signed, a bill rate covers every line, and the total matches a second calculation. Send Invoice is available only once the invoice is Ready. That publishes it to the company's client portal. When the client records a payment notice, the status becomes Payment submitted. Confirm received marks it Paid. The printable page uses the browser's print dialog.

Do not reuse example PINs for a real crew.

## Client portal

A client company signs in at `/portal`. The account is created from the command line. There is no self sign-up and no admin screen for it.

```bash
node server/cli.js create-client --company "North Client" --username north.office --password "correct-horse" --name "North Office"
node server/cli.js list-clients
```

The password follows the admin rule: at least 10 characters, including a letter. `--name` is optional and defaults to the company name. You can pass the password as `AIRMAZTERZ_CLIENT_PASSWORD` instead of `--password`.

The page is one week for that company: the same Monday–Sunday week, ending Sunday, Central Time, the company's job sites, and for the chosen week the regular, overtime, and total hours on each site plus the workers who were there and their hours. The company id comes from the account. The request cannot choose a company.

Below the week, the company sees invoices Airmazterz has sent. Each invoice lists the worker, job site, regular hours, overtime hours, bill rate, and line total. Overtime is billed at 1.5× the bill rate. Pay records a payment notice (ACH, check, or other, plus amount, reference, and date). It does not charge a card or bank account. Airmazterz then confirms the payment was received.

Client accounts are not crew and not admins. They cannot open the timesheet, the week review, or `/admin`. The week on this page does not include pay rates, bill rates, PINs, GPS, worker notes, or other companies. A sent invoice shows the bill rate for its own lines and does not show pay rates.

## What the crew sees

1. Log in with a username and PIN. The screen does not list names, and there is no Administrator choice.
2. Pick the week (it starts on the current week and snaps to Sunday), the project, and the foreman.
3. Clock in and clock out. Each one asks for GPS and saves the result with that punch.
4. Review Monday–Sunday hours, regular time, overtime, and the total. Those numbers are calculated on the server from closed punches.
5. Add optional notes, type the foreman's signature, and submit.

Hours land on the Central Time day of the clock-in, including when a shift crosses midnight. Overtime is the time after 40 hours for that person across every project in the Monday–Sunday week. Punches are counted in clock-in order, so hours after the 40th hour are overtime on whichever project those punches belong to. A punch that crosses 40 hours is split. Each timesheet still shows only that project's hours, with that project's share of the weekly regular and overtime. An open punch is not included until clock-out. Submitting the same employee, week, and project twice is rejected.

## When GPS fails

Clock in and clock out each try a high-accuracy fix (12 second timeout), then try once more. A fix from the last two minutes is reused if one exists. If there is still nothing, the punch is saved as **no location** with the reason (permission denied, unavailable, or timed out). The worker is not blocked.

The last fix is kept in memory only. Logout clears it, the session token, and any older punch cache the previous app left in local storage. Punches themselves are not stored in the browser.

## Security

- Passwords and PINs are bcrypt hashes. Sessions are random tokens stored only as a SHA-256 hash. A session lasts 16 hours and is cancelled on logout.
- `/api/me`, `/api/projects`, `/api/week`, `/api/clock`, and `/api/timesheets` require a crew or admin session. `/api/admin/week`, `/api/admin/password`, and the `/admin` dashboard APIs require an admin session: no session is 401, and a crew session is 403. `/api/portal/me`, `/api/portal/week`, and `/api/portal/invoices` require a client session. A client token is rejected on crew and admin routes, and a crew or admin token is rejected on the portal. Invoice routes use the company on the client session. There is no public employee registry.
- Five wrong attempts lock that username and that client address for 15 minutes. A wrong current password on the admin password change counts as one of those attempts. The client portal uses the same lockout. Failures are stored and can be listed with `login-attempts`.
- API responses are `Cache-Control: no-store`. A browser `Origin` that is not this app is rejected. `Access-Control-Allow-Origin: *` is not used.
- Headers include a content security policy (`script-src 'self'`), `nosniff`, frame denial, a referrer policy, and a geolocation permission policy. HSTS is sent on HTTPS only, so local HTTP is unaffected.

## Agent API

An outside agent, such as Grok Bot, calls one endpoint with its own token. The token is not a crew or admin session. It works only on `POST /api/agent/commands`. A session token is rejected there, and an agent token is rejected on every other route.

```bash
node server/cli.js create-agent-token --label "Grok Bot"
node server/cli.js list-agent-tokens
node server/cli.js revoke-agent-token --id <id>
node server/cli.js agent-audit --limit 50
```

`create-agent-token` prints the token once. The database stores only its hash. The audit log records each call with the label, the command, and the arguments, with any PIN replaced by `[redacted]`.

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

## Out of scope for this phase

Editing hours, payroll export, geofencing, offline punch queue, app-store packaging, and deployment. The week review is read-only.

## Decisions to confirm

- The week is Monday–Sunday in `America/Chicago`, and the week-ending date is that Sunday.
- Overtime is one 40-hour line per person per week, then split onto projects in clock-in order.
- A client lockout is the IP address. On a shared crew phone, five bad PINs lock that phone for every account for 15 minutes.
- The session is a bearer token in `sessionStorage`, not a cookie, so a later Capacitor wrapper can move it into secure storage. It lasts 16 hours.
- Login itself does not capture GPS. Clock in and clock out do.
