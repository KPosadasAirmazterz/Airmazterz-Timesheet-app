/** Shared Airmazterz trade / profession list. Keep in sync with public/shared/trades.js. */

export const TRADES = [
  "Commercial HVAC",
  "Sheet Metal",
  "Pipefitting",
  "Plumbing",
  "Electrical",
  "Welding",
  "Concrete",
  "Carpentry",
  "Drywall",
  "Masonry",
  "Class A CDL Driver",
  "Heavy Equipment Operator",
  "General Labor",
];

export const POSITIONS = [...TRADES, "Other"];

export function isListedTrade(value) {
  return TRADES.includes(value);
}

export function cleanTradeText(value, max = 80) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") {
    const error = new Error("Trade is invalid.");
    error.status = 400;
    throw error;
  }
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length > max) {
    const error = new Error(`Trade must be ${max} characters or fewer.`);
    error.status = 400;
    throw error;
  }
  return cleaned;
}

/** Store listed trades as-is. Custom "Other" text is stored as the custom trade. */
export function resolveTrade(trade, tradeOther) {
  const selected = typeof trade === "string" ? trade.trim() : "";
  if (!selected) return { position: "", positionOther: "", label: "" };
  if (selected === "Other") {
    const other = cleanTradeText(tradeOther);
    if (!other) return { position: "", positionOther: "", label: "" };
    return { position: "Other", positionOther: other, label: other };
  }
  if (isListedTrade(selected)) return { position: selected, positionOther: "", label: selected };
  const custom = cleanTradeText(selected);
  return { position: "Other", positionOther: custom, label: custom };
}

export function tradeLabel(position, other) {
  if (position === "Other" && other) return other;
  if (position === "Other") return "";
  return position || "";
}

export function splitTrade(stored) {
  const value = String(stored || "").trim();
  if (!value) return { trade: "", tradeOther: "" };
  if (value.startsWith("Other: ")) return { trade: "Other", tradeOther: value.slice(7).trim() };
  if (isListedTrade(value)) return { trade: value, tradeOther: "" };
  if (value === "Other") return { trade: "Other", tradeOther: "" };
  return { trade: "Other", tradeOther: value };
}

export function workerTradeFromApplication(position, other) {
  return tradeLabel(position, other);
}
