import { recordAdminAudit } from "./audit.js";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function projectLabel({ name, poNumber, labelMode, companyName, companyAddress, companyCity }) {
  const address = [companyAddress, companyCity]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
  const site = name || "";
  let addressLabel = site;
  if (companyName && address) addressLabel = `${companyName}, ${address} — ${site}`;
  else if (companyName) addressLabel = `${companyName} — ${site}`;
  const po = typeof poNumber === "string" ? poNumber.trim() : "";
  if (labelMode === "po" && po) return po;
  return addressLabel;
}

function cleanPo(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw fail(400, "PO number must be text.");
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  if (cleaned.length > 40) throw fail(400, "PO number must be 40 characters or fewer.");
  return cleaned;
}

export function setProjectLabel(db, projectId, { poNumber, labelMode }, actor) {
  const project = db
    .prepare(
      `SELECT p.id, p.name, p.po_number, p.label_mode, c.name AS company_name
       FROM projects p
       LEFT JOIN companies c ON c.id = p.company_id
       WHERE p.id = ?`,
    )
    .get(projectId);
  if (!project) throw fail(404, "Project not found.");
  if (labelMode !== "address" && labelMode !== "po") throw fail(400, "Label must be address or po.");
  const nextPo = cleanPo(poNumber);
  const before = {
    id: project.id,
    name: project.name,
    poNumber: project.po_number || null,
    labelMode: project.label_mode || "address",
  };
  const after = { ...before, poNumber: nextPo, labelMode };
  if (JSON.stringify(before) === JSON.stringify(after)) return after;
  db.transaction(() => {
    db.prepare("UPDATE projects SET po_number = ?, label_mode = ? WHERE id = ?").run(nextPo, labelMode, project.id);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "project.label",
      targetType: "project",
      targetId: project.id,
      before,
      after,
    });
  })();
  return after;
}
