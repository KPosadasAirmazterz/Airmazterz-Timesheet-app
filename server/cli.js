import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEmployee,
  createProject,
  deactivateEmployee,
  deleteEmployee,
  deleteProject,
  listEmployees,
  listLoginAttempts,
  listProjects,
} from "./accounts.js";
import { createAgentToken, listAgentAudit, listAgentTokens, revokeAgentToken } from "./agent.js";
import { listAdminAudit } from "./audit.js";
import {
  adminIdByUsername,
  assignProject,
  companyByName,
  companyDirectory,
  createCompany,
  projectByName,
  setCompanyOwner,
  setProjectOwner,
  updateCompany,
} from "./companies.js";
import { defaultDbPath, openDatabase } from "./db.js";
import { createClientAccount, listClientAccounts } from "./portal.js";

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument ${arg}`);
    const key = arg.slice(2);
    const value = rest[i + 1];
    if (value == null || value.startsWith("--")) throw new Error(`Missing value for --${key}`);
    opts[key] = value;
    i += 1;
  }
  return { command, opts };
}

function printHelp() {
  console.log(`Airmazterz timesheet — local setup

Usage:
  node server/cli.js create-employee --username <username> --name <display name> --pin <pin>
  node server/cli.js create-admin --username <username> --name <display name> --password <password>
  node server/cli.js create-client --company <company name> --username <username> --password <password> [--name <display name>]
  node server/cli.js list-clients
  node server/cli.js create-project --name <project name> --owner <admin username> [--company <company name>]
  node server/cli.js list-employees
  node server/cli.js list-projects
  node server/cli.js login-attempts [--limit 50]
  node server/cli.js deactivate-employee --username <username>
  node server/cli.js delete-employee --username <username>
  node server/cli.js delete-project --name <project name>
  node server/cli.js create-company --name <company name> --owner <admin username> [--contact <name>] [--phone <phone>] [--city <city>] [--address <address>] [--active yes|no]
  node server/cli.js update-company --name <company name> [--rename <name>] [--contact <name>] [--phone <phone>] [--city <city>] [--address <address>] [--active yes|no]
  node server/cli.js list-companies
  node server/cli.js assign-project --project <project name> --company <company name|Unassigned>
  node server/cli.js set-company-owner --company <company name> --owner <admin username>
  node server/cli.js set-project-owner --project <project name> --owner <admin username>
  node server/cli.js admin-audit [--limit 50]
  node server/cli.js create-agent-token --label <name>
  node server/cli.js revoke-agent-token --id <id>
  node server/cli.js list-agent-tokens
  node server/cli.js agent-audit [--limit 50]

Employee PINs are 6 to 8 digits. Admin passwords are at least 10 characters and must include a letter.
An admin signs in on the same screen and sees the read-only week review. Crew accounts cannot open it.
create-client makes a read-only portal login for one company. The password rule matches an admin password.
Pass --password or set AIRMAZTERZ_CLIENT_PASSWORD. The account signs in at /portal and cannot open the crew or admin screens.
--name is optional and defaults to the company name. There is no self sign-up.
New companies and new projects need an owning admin. Ownership organizes the dashboard; every admin can still see and change every company.
Pass --company Unassigned to leave a project without a company. Existing projects stay unassigned until you assign them.
delete-employee and delete-project deactivate that person or job site. Punches and timesheets are kept.

Pass the PIN as the AIRMAZTERZ_PIN environment variable instead of --pin to keep it out of shell history.
The database file is DB_PATH, or data/airmazterz.sqlite when DB_PATH is unset.
Nothing is seeded automatically. A fresh database has no employees and no projects.`);
}

function printEmployees(rows) {
  if (rows.length === 0) {
    console.log("No employees.");
    return;
  }
  for (const row of rows) {
    const state = row.active ? "active" : "inactive";
    console.log(`${row.username}\t${row.name}\t${row.role}\t${state}\t${row.id}`);
  }
}

function printProjects(rows) {
  if (rows.length === 0) {
    console.log("No projects.");
    return;
  }
  for (const row of rows) {
    const state = row.active ? "active" : "inactive";
    const company = row.company_name || "Unassigned";
    const owner = row.owner_username || "-";
    console.log(`${row.name}\t${state}\t${row.id}\t${company}\t${owner}`);
  }
}

function parseActive(value) {
  const token = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "active"].includes(token)) return true;
  if (["0", "false", "no", "inactive"].includes(token)) return false;
  throw new Error("Active must be yes or no.");
}

function blankToNull(value) {
  if (value == null) return undefined;
  return value;
}

function printCompanies(db) {
  const { companies, projects } = companyDirectory(db);
  if (companies.length === 0) console.log("No companies.");
  for (const company of companies) {
    const state = company.active ? "active" : "inactive";
    console.log(
      `${company.name}\t${state}\t${company.owner_username}\t${company.city || "-"}\t${company.contact_name || "-"}\t${company.phone || "-"}\t${company.address || "-"}\t${company.id}`,
    );
    const sites = projects.filter((project) => project.company_id === company.id);
    for (const site of sites) {
      console.log(`  ${site.name}\t${site.owner_username || "-"}\t${site.id}`);
    }
  }
  const unassigned = projects.filter((project) => !project.company_id);
  if (unassigned.length) {
    console.log("Unassigned");
    for (const site of unassigned) {
      console.log(`  ${site.name}\t${site.owner_username || "-"}\t${site.id}`);
    }
  }
}

function printAdminAudit(rows) {
  if (rows.length === 0) {
    console.log("No admin activity.");
    return;
  }
  for (const row of rows) {
    console.log(
      `${row.created_at}\t${row.central_time}\t${row.actor}\t${row.action}\t${row.target_type}\t${row.target_id || "-"}\t${row.before_json || "-"}\t${row.after_json || "-"}`,
    );
  }
}

function printClients(rows) {
  if (rows.length === 0) {
    console.log("No client accounts.");
    return;
  }
  for (const row of rows) {
    const state = row.active ? "active" : "inactive";
    console.log(`${row.username}\t${row.name}\t${row.company_name}\t${state}\t${row.id}`);
  }
}

function printAttempts(rows) {
  if (rows.length === 0) {
    console.log("No login attempts.");
    return;
  }
  for (const row of rows) {
    const result = row.success ? "ok" : "failed";
    console.log(`${row.created_at}\t${result}\t${row.username}\t${row.client_key}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    return;
  }
  const { command, opts } = parseArgs(argv);
  const db = openDatabase(process.env.DB_PATH || defaultDbPath());
  try {
    if (command === "create-employee") {
      const pin = opts.pin || process.env.AIRMAZTERZ_PIN;
      const employee = await createEmployee(db, {
        username: opts.username,
        name: opts.name,
        pin,
        role: "employee",
        actor: "cli",
      });
      console.log(`Created ${employee.role} ${employee.username} (${employee.name}) ${employee.id}`);
      return;
    }
    if (command === "create-admin") {
      const password = opts.password || opts.pin || process.env.AIRMAZTERZ_PIN;
      const employee = await createEmployee(db, {
        username: opts.username,
        name: opts.name,
        pin: password,
        role: "admin",
        actor: "cli",
      });
      console.log(`Created admin ${employee.username} (${employee.name}) ${employee.id}`);
      return;
    }
    if (command === "create-client") {
      const password = opts.password || process.env.AIRMAZTERZ_CLIENT_PASSWORD;
      const client = await createClientAccount(db, {
        company: opts.company,
        username: opts.username,
        name: opts.name,
        password,
        actor: "cli",
      });
      console.log(`Created client ${client.username} (${client.name}) for ${client.companyName} ${client.id}`);
      return;
    }
    if (command === "list-clients") {
      printClients(listClientAccounts(db));
      return;
    }
    if (command === "create-project") {
      if (!opts.owner) throw new Error("New projects need an owning admin. Pass --owner <admin username>.");
      const ownerId = adminIdByUsername(db, opts.owner);
      let companyId = null;
      if (opts.company && opts.company.trim().toLowerCase() !== "unassigned") {
        companyId = companyByName(db, opts.company).id;
      }
      const project = createProject(db, { name: opts.name, ownerId, companyId, actor: "cli" });
      console.log(`Created project ${project.name} ${project.id}`);
      return;
    }
    if (command === "list-employees") {
      printEmployees(listEmployees(db));
      return;
    }
    if (command === "list-projects") {
      printProjects(listProjects(db));
      return;
    }
    if (command === "login-attempts") {
      printAttempts(listLoginAttempts(db, opts.limit));
      return;
    }
    if (command === "deactivate-employee") {
      const result = deactivateEmployee(db, opts.username, "cli");
      console.log(`Deactivated ${result.username}. Existing sessions were cancelled.`);
      return;
    }
    if (command === "delete-employee") {
      const result = deleteEmployee(db, opts.username, "cli");
      console.log(
        `Deactivated ${result.username}. Hours and timesheets were kept. Existing sessions were cancelled.`,
      );
      return;
    }
    if (command === "delete-project") {
      const result = deleteProject(db, opts.name, "cli");
      console.log(`Deactivated project ${result.name}. Hours and timesheets were kept.`);
      return;
    }
    if (command === "create-company") {
      const company = createCompany(
        db,
        {
          name: opts.name,
          ownerId: adminIdByUsername(db, opts.owner),
          contactName: blankToNull(opts.contact),
          phone: blankToNull(opts.phone),
          city: blankToNull(opts.city),
          address: blankToNull(opts.address),
          active: opts.active == null ? undefined : parseActive(opts.active),
        },
        "cli",
      );
      console.log(`Created company ${company.name} ${company.id}`);
      return;
    }
    if (command === "update-company") {
      const current = companyByName(db, opts.name);
      const patch = {};
      if (opts.rename != null) patch.name = opts.rename;
      if (opts.contact != null) patch.contactName = opts.contact;
      if (opts.phone != null) patch.phone = opts.phone;
      if (opts.city != null) patch.city = opts.city;
      if (opts.address != null) patch.address = opts.address;
      if (opts.active != null) patch.active = parseActive(opts.active);
      if (Object.keys(patch).length === 0) {
        throw new Error("Nothing to change. Pass --rename, --contact, --phone, --city, --address, or --active.");
      }
      const company = updateCompany(db, current.id, patch, "cli");
      console.log(`Updated company ${company.name} ${company.id}`);
      return;
    }
    if (command === "list-companies") {
      printCompanies(db);
      return;
    }
    if (command === "assign-project") {
      const project = projectByName(db, opts.project);
      const companyToken = opts.company == null ? "" : opts.company.trim();
      if (!companyToken) throw new Error("Pass --company <company name> or --company Unassigned.");
      const companyId =
        companyToken.toLowerCase() === "unassigned" ? null : companyByName(db, companyToken).id;
      const updated = assignProject(db, project.id, companyId, "cli");
      console.log(
        updated.companyId
          ? `Assigned ${project.name} to ${companyByName(db, companyToken).name}.`
          : `Moved ${project.name} to Unassigned.`,
      );
      return;
    }
    if (command === "set-company-owner") {
      const company = companyByName(db, opts.company);
      const updated = setCompanyOwner(db, company.id, adminIdByUsername(db, opts.owner), "cli");
      console.log(`Owner of ${updated.name} is now ${opts.owner.trim().toLowerCase()}.`);
      return;
    }
    if (command === "set-project-owner") {
      const project = projectByName(db, opts.project);
      setProjectOwner(db, project.id, adminIdByUsername(db, opts.owner), "cli");
      console.log(`Owner of ${project.name} is now ${opts.owner.trim().toLowerCase()}.`);
      return;
    }
    if (command === "admin-audit") {
      printAdminAudit(listAdminAudit(db, opts.limit));
      return;
    }
    if (command === "create-agent-token") {
      const created = createAgentToken(db, opts.label);
      console.log(`Agent token (shown once)\nid: ${created.id}\nlabel: ${created.label}\ntoken: ${created.token}`);
      return;
    }
    if (command === "revoke-agent-token") {
      const revoked = revokeAgentToken(db, opts.id);
      console.log(
        revoked.already
          ? `Already revoked ${revoked.label} (${revoked.id}).`
          : `Revoked ${revoked.label} (${revoked.id}).`,
      );
      return;
    }
    if (command === "list-agent-tokens") {
      const rows = listAgentTokens(db);
      if (rows.length === 0) console.log("No agent tokens.");
      for (const row of rows) {
        console.log(
          `${row.id}\t${row.label}\tcreated ${row.created_at}\tlast ${row.last_used_at || "never"}\trevoked ${row.revoked_at || "no"}`,
        );
      }
      return;
    }
    if (command === "agent-audit") {
      const rows = listAgentAudit(db, opts.limit);
      if (rows.length === 0) console.log("No agent audit entries.");
      for (const row of rows) {
        console.log(
          `${row.created_at}\t${row.central_time}\t${row.token_label || "-"}\t${row.command || "-"}\t${row.result}\t${row.message || "-"}\t${row.args_json || "-"}`,
        );
      }
      return;
    }
    throw new Error(`Unknown command ${command}. Run with --help.`);
  } finally {
    db.close();
  }
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}
