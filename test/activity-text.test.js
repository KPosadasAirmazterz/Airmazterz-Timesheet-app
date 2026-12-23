import assert from "node:assert/strict";
import test from "node:test";
import {
  actionLabel,
  activityChanges,
  activitySummary,
  isSecretKey,
  redactRecord,
} from "../public/activity-text.js";

const names = {
  owners: new Map([
    ["admin-a", "Test Admin"],
    ["admin-b", "Test Owner"],
  ]),
  companies: new Map([["co-north", "TEST Co North"]]),
};

test("activity labels are plain English and unknown actions still read as words", () => {
  assert.equal(actionLabel("company.create"), "Created company");
  assert.equal(actionLabel("company.update"), "Edited company");
  assert.equal(actionLabel("company.delete"), "Deleted company");
  assert.equal(actionLabel("company.archive"), "Archived company");
  assert.equal(actionLabel("company.unarchive"), "Unarchived company");
  assert.equal(actionLabel("company.attachment"), "Uploaded file");
  assert.equal(actionLabel("project.assign"), "Moved job site");
  assert.equal(actionLabel("project.move"), "Moved job site");
  assert.equal(actionLabel("company.set_owner"), "Changed owner");
  assert.equal(actionLabel("company.portal"), "Updated company login");
  assert.equal(actionLabel("company.foreman_add"), "Added foreman");
  assert.equal(actionLabel("company.foreman_remove"), "Removed foreman");
  assert.equal(actionLabel("project.set_owner"), "Changed owner");
  assert.equal(actionLabel("employee.assign"), "Updated assignment");
  assert.equal(actionLabel("employee.set_pay_rate"), "Saved hourly rate");
  assert.equal(actionLabel("employee.create"), "Added worker");
  assert.equal(actionLabel("employee.document"), "Uploaded document");
  assert.equal(actionLabel("admin.create"), "Added admin");
  assert.equal(actionLabel("admin.invite"), "Created set-password link");
  assert.equal(actionLabel("admin.setup"), "Set password from invite");
  assert.equal(actionLabel("employee.deactivate"), "Deactivated worker");
  assert.equal(actionLabel("employee.reactivate"), "Reactivated worker");
  assert.equal(actionLabel("employee.deactivate", { before: { role: "admin" } }), "Deactivated admin");
  assert.equal(actionLabel("employee.delete"), "Deleted worker");
  assert.equal(actionLabel("employee.delete", { before: { role: "admin" } }), "Deleted admin");
  assert.equal(actionLabel("project.deactivate"), "Deactivated job site");
  assert.equal(actionLabel("project.delete"), "Deleted job site");
  assert.equal(actionLabel("api_key.create"), "Created API key");
  assert.equal(actionLabel("api_key.revoke"), "Revoked API key");
  assert.equal(actionLabel("new_hire.view"), "Viewed new-hire packet");
  assert.equal(actionLabel("new_hire.reveal"), "Showed a hidden number");
  assert.equal(actionLabel("new_hire.attach"), "Attached new-hire packet");
  assert.equal(actionLabel("new_hire.send"), "Sent new-hire packet");
  assert.equal(actionLabel("passkey.revoke"), "Revoked phone login");
  assert.equal(actionLabel("timesheet.export"), "Timesheet export");
  assert.equal(actionLabel(""), "Updated record");
});

test("activity text shows only changed fields and resolves owner and company names", () => {
  const edited = activityChanges(
    {
      before: {
        id: "co-1",
        name: "TEST Co North",
        contactName: "Pat Lee",
        phone: "214-555-0100",
        city: "Dallas",
        address: "100 Main St",
        active: true,
        ownerId: "admin-a",
      },
      after: {
        id: "co-1",
        name: "TEST Co North",
        contactName: "Pat Lee",
        phone: "214-555-0100",
        city: "Plano",
        address: "100 Main St",
        active: true,
        ownerId: "admin-a",
      },
    },
    names,
  );
  assert.deepEqual(edited, ["City: Dallas → Plano"]);

  const moved = activityChanges(
    {
      before: { id: "site-1", name: "TEST Spare Site", active: true, companyId: null, ownerId: "admin-a" },
      after: { id: "site-1", name: "TEST Spare Site", active: true, companyId: "co-north", ownerId: "admin-a" },
    },
    names,
  );
  assert.deepEqual(moved, ["Company: Unassigned → TEST Co North"]);

  const owner = activitySummary(
    {
      action: "company.set_owner",
      actor: "Test Admin (test.admin)",
      centralTime: "2026-12-11 01:49:03 CT",
      before: { id: "co-1", name: "TEST Co North", ownerId: "admin-a" },
      after: { id: "co-1", name: "TEST Co North", ownerId: "admin-b" },
    },
    names,
  );
  assert.equal(owner.title, "Changed owner · TEST Co North");
  assert.equal(owner.meta, "Test Admin (test.admin) · 2026-12-11 01:49:03 CT");
  assert.deepEqual(owner.lines, ["Owner: Test Admin → Test Owner"]);

  const created = activityChanges(
    {
      before: null,
      after: {
        id: "co-2",
        name: "TEST Co Web",
        contactName: "",
        phone: "214-555-0177",
        city: "Dallas",
        address: "",
        active: true,
        ownerId: "admin-a",
        password_hash: "$2b$12$abcdefghijklmnopqrstuv",
        pin: "246810",
      },
    },
    names,
  );
  assert.deepEqual(created, [
    "Name: TEST Co Web",
    "Phone: 214-555-0177",
    "City: Dallas",
    "Owner: Test Admin",
    "Active: Yes",
  ]);
  assert.equal(created.join(" ").includes("246810"), false);
  assert.equal(created.join(" ").includes("$2b$"), false);

  const uploaded = activityChanges(
    {
      before: null,
      after: {
        name: "ZZ Test Co",
        filename: "signed proposal.pdf",
        contentType: "application/pdf",
        sizeBytes: 42,
        uploadedBy: "Test Admin (test.admin)",
        attachmentId: "att-1",
      },
    },
    names,
  );
  assert.deepEqual(uploaded, [
    "Name: ZZ Test Co",
    "File: signed proposal.pdf",
    "Type: application/pdf",
    "Size: 42",
    "Uploaded by: Test Admin (test.admin)",
    "Attachment: att-1",
  ]);

  const removed = activityChanges(
    {
      before: { id: "site-1", name: "TEST Spare Site", companyId: "co-north", ownerId: "admin-a", active: true },
      after: null,
    },
    names,
  );
  assert.deepEqual(removed, [
    "Name: TEST Spare Site",
    "Company: TEST Co North",
    "Owner: Test Admin",
    "Active: Yes",
  ]);
});

test("a company email change is shown in the activity text", () => {
  const lines = activityChanges(
    {
      before: { name: "TEST Co", email: "" },
      after: { name: "TEST Co", email: "pat.lee@example.com" },
    },
    names,
  );
  assert.deepEqual(lines, ["Email: — → pat.lee@example.com"]);
});

test("secrets are omitted from the readable lines and the raw details", () => {
  assert.equal(isSecretKey("password_hash"), true);
  assert.equal(isSecretKey("pin"), true);
  assert.equal(isSecretKey("token"), true);
  assert.equal(isSecretKey("city"), false);
  assert.equal(isSecretKey("ssn"), true);
  assert.equal(isSecretKey("accountNumber"), true);
  assert.equal(isSecretKey("routingNumber"), true);
  assert.equal(isSecretKey("dateOfBirth"), true);
  assert.equal(isSecretKey("passportNumber"), true);
  assert.equal(isSecretKey("accountType"), false);
  const raw = redactRecord({
    name: "Test Worker",
    password_hash: "$2b$12$abcdefghijklmnopqrstuv",
    pin: "246810",
    token: "session-token",
    note: "$2a$12$notreallyahashbutmatches",
  });
  assert.deepEqual(raw, { name: "Test Worker", note: "[redacted]" });
});
