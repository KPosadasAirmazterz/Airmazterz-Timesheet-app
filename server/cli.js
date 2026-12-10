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
import { defaultDbPath, openDatabase } from "./db.js";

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
  node server/cli.js create-project --name <project name>
  node server/cli.js list-employees
  node server/cli.js list-projects
  node server/cli.js login-attempts [--limit 50]
  node server/cli.js deactivate-employee --username <username>
  node server/cli.js delete-employee --username <username>
  node server/cli.js delete-project --name <project name>
  node server/cli.js create-agent-token --label <name>
  node server/cli.js revoke-agent-token --id <id>
  node server/cli.js list-agent-tokens
  node server/cli.js agent-audit [--limit 50]

Employee PINs are 6 to 8 digits. Admin passwords are at least 10 characters and must include a letter.
An admin signs in on the same screen and sees the read-only week review. Crew accounts cannot open it.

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
    console.log(`${row.name}\t${state}\t${row.id}`);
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
      });
      console.log(`Created admin ${employee.username} (${employee.name}) ${employee.id}`);
      return;
    }
    if (command === "create-project") {
      const project = createProject(db, { name: opts.name });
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
      const result = deactivateEmployee(db, opts.username);
      console.log(`Deactivated ${result.username}. Existing sessions were cancelled.`);
      return;
    }
    if (command === "delete-employee") {
      const result = deleteEmployee(db, opts.username);
      console.log(
        `Deleted ${result.username}: ${result.punches} punches, ${result.timesheets} timesheets, ${result.sessions} sessions, ${result.attempts} login attempts.`,
      );
      return;
    }
    if (command === "delete-project") {
      const result = deleteProject(db, opts.name);
      console.log(`Deleted project ${result.name}: ${result.punches} punches, ${result.timesheets} timesheets.`);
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
