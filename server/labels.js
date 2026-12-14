export function projectLabel({ name, companyName, companyAddress, companyCity }) {
  const address = [companyAddress, companyCity]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
  const site = name || "";
  if (companyName && address) return `${companyName}, ${address} — ${site}`;
  if (companyName) return `${companyName} — ${site}`;
  return site;
}
