/** Shared Airmazterz trade / profession list. Keep in sync with server/trades.js. */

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

export function splitTrade(stored) {
  const value = String(stored || "").trim();
  if (!value) return { trade: "", tradeOther: "" };
  if (value.startsWith("Other: ")) return { trade: "Other", tradeOther: value.slice(7).trim() };
  if (isListedTrade(value)) return { trade: value, tradeOther: "" };
  if (value === "Other") return { trade: "Other", tradeOther: "" };
  return { trade: "Other", tradeOther: value };
}

export function resolvedTrade(selectValue, otherText) {
  const selected = String(selectValue || "").trim();
  if (!selected) return "";
  if (selected === "Other") return String(otherText || "").trim();
  return selected;
}

export function fillTradeSelect(select, { blankLabel = "Select a trade", translate = (text) => text } = {}) {
  select.replaceChildren();
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = translate(blankLabel);
  select.append(blank);
  for (const trade of POSITIONS) {
    const option = document.createElement("option");
    option.value = trade;
    option.textContent = translate(trade);
    select.append(option);
  }
}

export function bindTradeOther(select, wrap) {
  const sync = () => {
    wrap.hidden = select.value !== "Other";
  };
  select.addEventListener("change", sync);
  sync();
  return sync;
}

export function applyTradeValue(select, otherInput, wrap, stored) {
  const split = splitTrade(stored);
  select.value = split.trade;
  if (otherInput) otherInput.value = split.tradeOther;
  if (wrap) wrap.hidden = select.value !== "Other";
}
