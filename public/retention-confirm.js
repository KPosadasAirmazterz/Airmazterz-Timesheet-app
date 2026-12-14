/** The delete request is built only after the admin confirms. */
export function deletionBody(pending, confirmed) {
  if (confirmed !== true || !pending) return null;
  const body = { confirm: true };
  if (typeof pending.recordId === "string" && pending.recordId) body.recordId = pending.recordId;
  return body;
}
