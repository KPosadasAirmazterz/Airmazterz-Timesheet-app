/** Fill blank company boxes from a parsed proposal. Never replace a value already entered. */

const SCALAR = [
  ["name", "Company name"],
  ["contactName", "Contact name"],
  ["phone", "Phone"],
  ["email", "Email"],
  ["address", "Address"],
  ["city", "City"],
  ["overtimeTerms", "Overtime terms"],
];

function text(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function sameText(left, right) {
  return text(left).toLowerCase() === text(right).toLowerCase();
}

function samePhone(left, right) {
  const a = String(left ?? "").replace(/\D/g, "");
  const b = String(right ?? "").replace(/\D/g, "");
  if (a.length >= 7 && a === b) return true;
  return sameText(left, right);
}

function sameRate(left, right) {
  const a = Number(String(left ?? "").replace(/[$,\s]/g, ""));
  const b = Number(right);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) < 0.001;
}

function tradeKey(value) {
  return text(value).toLowerCase();
}

/**
 * current is the company form. parsed is parseProposalText().
 * fill holds only the boxes that were blank. skipped lists boxes left alone
 * because they already had a different value.
 */
export function fillBlankCompanyFields(current, parsed) {
  const fill = {};
  const skipped = [];
  const source = parsed || {};
  for (const [key, label] of SCALAR) {
    const existing = text(current?.[key]);
    const incoming = source[key]?.value ?? "";
    if (!text(incoming) || !existing) {
      fill[key] = !existing && text(incoming) ? source[key] : null;
      continue;
    }
    const same = key === "phone" ? samePhone(existing, incoming) : sameText(existing, incoming);
    if (!same) skipped.push({ field: key, label });
    fill[key] = null;
  }
  const billRates = [];
  const have = new Map();
  for (const row of current?.billRates || []) {
    const key = tradeKey(row?.trade);
    if (key) have.set(key, row);
  }
  for (const rate of source.billRates || []) {
    const key = tradeKey(rate?.trade);
    if (!key) continue;
    const row = have.get(key);
    if (!row || !text(row.rate)) {
      billRates.push(rate);
      continue;
    }
    if (!sameRate(row.rate, rate.rate)) skipped.push({ field: "billRate", label: rate.trade });
  }
  return { fill, billRates, skipped };
}
