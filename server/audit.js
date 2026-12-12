const ACTOR_MAX = 200;

export function centralStamp(date) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  if (parts.hour === "24") parts.hour = "00";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} CT`;
}

export function adminActor(employee) {
  if (!employee) return "cli";
  if (typeof employee.apiKeyLabel === "string" && employee.apiKeyLabel.trim()) {
    return `API key: ${employee.apiKeyLabel.trim()}`.slice(0, ACTOR_MAX);
  }
  if (employee.name && employee.username) return `${employee.name} (${employee.username})`;
  return employee.name || employee.username || "cli";
}

/**
 * Append-only. The admin_audit table rejects UPDATE and DELETE with triggers,
 * so this insert is the only write the application performs.
 */
export function recordAdminAudit(db, { actor, action, targetType, targetId, before, after, now = new Date() }) {
  db.prepare(
    `INSERT INTO admin_audit (
       created_at, central_time, actor, action, target_type, target_id, before_json, after_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    now.toISOString(),
    centralStamp(now),
    String(actor || "cli").slice(0, ACTOR_MAX),
    String(action).slice(0, 80),
    String(targetType).slice(0, 40),
    targetId == null ? null : String(targetId),
    before == null ? null : JSON.stringify(before),
    after == null ? null : JSON.stringify(after),
  );
}

export function listAdminAudit(db, limit = 100) {
  const capped = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return db
    .prepare(
      `SELECT id, created_at, central_time, actor, action, target_type, target_id, before_json, after_json
       FROM admin_audit
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(capped);
}
