# Fill in a company profile from a signed proposal

This is a spec only. The app does not do this today.

## What exists today

Creating a company is a form on the Companies tab. The admin types the fields and presses **Create company**. The saved fields are company name, contact name, phone, city, address, active, and owner. There is no file upload, no attachment table, and no PDF or DOCX handling. The only request size limit is JSON at 32kb (`express.json`). There is no 15 MB upload limit in the app.

`pay_rates` stores a worker's hourly rate. It is not a company bill rate, and the company record has no overtime terms.

The plain-button admin rule is not on main. It is in `docs/admin-design-rule.md` on the follow-up branch. This feature follows it: plain labeled buttons, no command line, no terminal.

## Upload

On the new-company card, the admin uses an **Upload proposal** button and chooses the signed proposal. First formats are PDF and DOCX only. The file must be 15 MB or smaller. That cap is new; it is not already enforced anywhere in the app.

The file stays attached to the company after save. Upload by itself does not create the company and does not write any field.

## What gets filled in

The app reads the proposal text and fills:

- company name
- contact name
- phone number
- bill rate for each trade or position named in the proposal (not one rate for the whole company)
- overtime terms, as written in the proposal

A field that is not in the text stays blank. The app does not guess.

City, address, owner, and active stay as they are today. The admin still sets those by hand. Owner is required on create, the same as now.

## Review, then Save

Auto-filled fields are highlighted. Where the text can be located, the screen shows the snippet it came from. The admin can change any field before saving.

Nothing is stored until the admin presses **Save**. A blank field is saved blank. Closing the page or uploading a different file does not write the company.

## Open question

Some signed proposals are scans or image-only PDFs. Whether those need OCR is not decided. The first version reads text from PDF and DOCX. A scan with no text leaves the fields blank.
