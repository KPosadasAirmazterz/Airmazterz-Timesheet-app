import { invoiceFigures, formatMoney } from "./shared/invoice-table.js";
import { PAYMENT_TERMS } from "./shared/payment-terms.js";

const sheet = document.querySelector("#invoice");
const errorEl = document.querySelector("#invoice-error");
const title = document.querySelector("#invoice-title");
const companyEl = document.querySelector("#invoice-company");
const weekEl = document.querySelector("#invoice-week");
const statusEl = document.querySelector("#invoice-status");
const body = document.querySelector("#invoice-body");
const termsEl = document.querySelector("#payment-terms");
const paymentEl = document.querySelector("#invoice-payment");
const back = document.querySelector("#invoice-back");

function formatLong(iso) {
  if (!iso) return "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function showError(message) {
  sheet.hidden = true;
  errorEl.hidden = false;
  errorEl.textContent = message;
}

const adminMatch = location.pathname.match(/^\/admin\/invoices\/([^/]+)$/);
const portalMatch = location.pathname.match(/^\/portal\/invoices\/([^/]+)$/);
const invoiceId = adminMatch?.[1] || portalMatch?.[1] || "";
const portal = Boolean(portalMatch);
const tokenKey = portal ? "airmazterz.portal" : "airmazterz.session";
back.href = portal ? "/portal" : "/admin";
back.textContent = portal ? "Back to portal" : "Back to admin";
termsEl.textContent = PAYMENT_TERMS;

async function load() {
  if (!invoiceId) {
    showError("Invoice not found.");
    return;
  }
  const token = sessionStorage.getItem(tokenKey) || "";
  if (!token) {
    showError(portal ? "Log in at the client portal, then open this invoice again." : "Log in as an admin, then open this invoice again.");
    return;
  }
  const path = portal ? `/api/portal/invoices/${invoiceId}` : `/api/admin/invoices/${invoiceId}`;
  let response;
  try {
    response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  } catch {
    showError("Could not reach the server.");
    return;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    showError(data.error || "Invoice not found.");
    return;
  }
  title.textContent = `Invoice ${data.number}`;
  companyEl.textContent = data.company?.name || "";
  weekEl.textContent = `Monday, ${formatLong(data.weekStart)} through Sunday, ${formatLong(data.weekEnding)}, Central Time.`;
  statusEl.textContent = data.statusLabel || "";
  body.replaceChildren(invoiceFigures(data));
  termsEl.textContent = PAYMENT_TERMS;
  if (data.payment) {
    paymentEl.hidden = false;
    paymentEl.textContent = `Payment notice: ${data.payment.methodLabel} ${formatMoney(data.payment.amount)} · ${data.payment.reference} · ${data.payment.date}.`;
  }
  sheet.hidden = false;
}

document.querySelector("#print-invoice").addEventListener("click", () => window.print());
load();
