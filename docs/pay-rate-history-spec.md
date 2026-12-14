# Pay rate history

This is a spec only. It does not add a cleanup job or change how a rate is saved.

Every rate change keeps the old rate, with the date that rate started. The new rate begins the day it is set. From the dashboard, that day is today in Central Time.

Rate history is kept for at least three years, to match federal payroll record rules (FLSA). Nothing in the app deletes a rate row or overwrites one. Any future cleanup must skip rows less than three years old.

## What the code does today

`pay_rates` is insert-only. `setPayRate` in `server/agent.js` adds a new row with the rate, the day it starts (`effective_date`), and `created_at`. The dashboard route uses that same insert. The app has no `UPDATE` and no `DELETE` for `pay_rates`, and the table has no trigger that blocks a delete. The field shows the latest row whose start date is today or earlier. Older rows stay.
