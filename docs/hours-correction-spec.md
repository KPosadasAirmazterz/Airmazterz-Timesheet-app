# Office hours correction

This is the rule for changing a worker's punch times after they were saved.

1. Before any hours edit, the foreman calls the office and explains the situation by phone.
2. The office then makes the edit in the admin week review. The button is labeled **Fix hours**. The admin clicks it, then clicks **Confirm**. There is no command line. See `docs/admin-design-rule.md`.
3. A reason is mandatory on every edit. Blank, silent, or reason-free edits are not allowed. The server rejects a correction that does not include a non-empty reason. The **Fix hours** button does not continue when the reason box is empty.
4. The client company sees that reason. Showing it on the `/portal` view of that week is planned and is not built yet.
5. Any edit forces the worker to re-sign. The signature, submission, and approval for that week are cleared, and the worker signs again. The new sheet goes back to the company portal, or to the admin week view when the worker is an Airmazterz foreman.
