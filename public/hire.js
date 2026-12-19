import { readDraft, writeDraft } from "./existing-draft.js";
import { applyCopy } from "./hire-content.js";
import { applyStatic, onLanguageChange, t, translateError } from "./packet-i18n.js";

const STEPS = ["intro", "w4", "w4adjust", "i9", "deposit", "sign"];
const STATES = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"],
  ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"],
  ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"],
  ["ID", "Idaho"], ["IL", "Illinois"], ["IN", "Indiana"], ["IA", "Iowa"],
  ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"],
  ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
  ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"],
  ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"],
  ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"],
  ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"],
  ["SC", "South Carolina"], ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"],
  ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
];

const token = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
const form = document.querySelector("#hire-form");
const formError = document.querySelector("#form-error");
const linkError = document.querySelector("#link-error");
const stepLabel = document.querySelector("#step-label");
const thanks = document.querySelector("#step-thanks");
const submitButton = document.querySelector("#submit-packet");

let stepIndex = 0;
let sending = false;
let errorKey = "";
let prefill = null;
let thanksData = null;

function setError(message) {
  errorKey = message || "";
  formError.hidden = !errorKey;
  formError.textContent = errorKey ? translateError(errorKey) : "";
  if (errorKey) formError.scrollIntoView({ block: "nearest" });
}

function checked(name) {
  const input = form.querySelector(`input[name="${name}"]:checked`);
  return input ? input.value : "";
}

function valueOf(id) {
  return document.querySelector(id).value.trim();
}

function paintStep(index, { scroll = false } = {}) {
  stepIndex = index;
  for (const name of STEPS) document.querySelector(`#step-${name}`).hidden = name !== STEPS[index];
  stepLabel.hidden = false;
  stepLabel.textContent = t("Step {current} of {total}", { current: index + 1, total: STEPS.length });
  if (scroll) window.scrollTo(0, 0);
}

function showStep(index) {
  setError("");
  paintStep(index, { scroll: true });
  if (STEPS[index] === "sign") ensurePad();
  if (prefill?.needsContact) savePacketDraft();
}

function ssnOk(value) {
  const ssn = String(value || "").replace(/\D/g, "");
  if (!/^\d{9}$/.test(ssn)) return "Enter a 9-digit Social Security number.";
  const area = ssn.slice(0, 3);
  const group = ssn.slice(3, 5);
  const serial = ssn.slice(5);
  if (area === "000" || area === "666" || area.startsWith("9") || group === "00" || serial === "0000") {
    return "Enter a valid Social Security number.";
  }
  return "";
}

function routingOk(value) {
  if (!/^\d{9}$/.test(value) || value === "000000000") return false;
  const d = value.split("").map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0;
}

function moneyOk(value) {
  const text = String(value ?? "").replace(/[$,\s]/g, "");
  return text === "" || /^\d+(\.\d{1,2})?$/.test(text);
}

function exemptChecked() {
  return document.querySelector("#w4-exempt").checked;
}

function contactNeeded() {
  return Boolean(prefill?.needsContact);
}

function validateContact() {
  if (!contactNeeded()) return "";
  if (!valueOf("#contact-address1")) return "Street address is required.";
  if (!valueOf("#contact-city")) return "City is required.";
  if (!document.querySelector("#contact-state").value) return "Choose a state.";
  if (!/^\d{5}(-\d{4})?$/.test(valueOf("#contact-zip"))) return "ZIP code must be a 5-digit ZIP code.";
  if (!valueOf("#contact-emergency-name")) return "Emergency contact name is required.";
  if (!valueOf("#contact-emergency-relationship")) return "Emergency contact relationship is required.";
  const digits = valueOf("#contact-emergency-phone").replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) return "Emergency contact phone must be a 10-digit US phone number.";
  return "";
}

function validateW4() {
  const contactError = validateContact();
  if (contactError) return contactError;
  if (!valueOf("#first-name")) return "First name is required.";
  if (valueOf("#middle-initial") && !/^[A-Za-z]$/.test(valueOf("#middle-initial"))) return "Middle initial is invalid.";
  if (!valueOf("#last-name")) return "Last name is required.";
  const ssnError = ssnOk(valueOf("#ssn"));
  if (ssnError) return ssnError;
  if (!exemptChecked() && !checked("filingStatus")) return "Choose a filing status.";
  return "";
}

function validateW4Adjust() {
  if (exemptChecked()) return "";
  if (!checked("step2")) return "Choose one option for Step 2.";
  const claiming = checked("claimDependents");
  if (!claiming) return "Choose whether you are claiming Step 3.";
  if (claiming === "yes") {
    const children = document.querySelector("#w4-children").value;
    const childCount = children === "" ? 0 : Number(children);
    if (!Number.isInteger(childCount) || childCount < 0 || childCount > 15) {
      return "Qualifying children must be a whole number from 0 to 15.";
    }
    const others = document.querySelector("#w4-other-dependents").value;
    const otherCount = others === "" ? 0 : Number(others);
    if (!Number.isInteger(otherCount) || otherCount < 0 || otherCount > 15) {
      return "Other dependents must be a whole number from 0 to 15.";
    }
    if (!moneyOk(valueOf("#w4-other-credits"))) return "Other credits must be dollars and cents.";
  }
  if (!moneyOk(valueOf("#w4-other-income"))) return "Other income must be dollars and cents.";
  if (!moneyOk(valueOf("#w4-deductions"))) return "Deductions must be dollars and cents.";
  if (!moneyOk(valueOf("#w4-extra"))) return "Extra withholding must be dollars and cents.";
  return "";
}

function validateI9() {
  if (!document.querySelector("#dob").value) return "Date of birth is required.";
  const citizenship = checked("citizenship");
  if (!citizenship) return "Choose a citizenship or immigration status.";
  if (citizenship === "permanent_resident" && !valueOf("#i9-a-number-resident")) return "Enter the A-Number.";
  if (citizenship === "authorized_alien") {
    const documentKind = checked("i9Document");
    if (!documentKind) return "Enter one number for the noncitizen authorized to work: A-Number, I-94, or foreign passport.";
    if (documentKind === "a_number" && !valueOf("#i9-a-number")) return "Enter the A-Number.";
    if (documentKind === "i94" && !valueOf("#i9-i94")) return "Enter the I-94 admission number.";
    if (documentKind === "passport" && (!valueOf("#i9-passport") || !valueOf("#i9-country"))) {
      return "Enter the foreign passport number.";
    }
  }
  const preparer = checked("preparerUsed");
  if (!preparer) return "Say whether a preparer or translator helped you.";
  if (preparer === "yes" && (!valueOf("#preparer-first") || !valueOf("#preparer-last") || !valueOf("#preparer-address1") || !valueOf("#preparer-city") || !valueOf("#preparer-state") || !valueOf("#preparer-zip") || !valueOf("#preparer-signature"))) {
    return "Preparer first name is required.";
  }
  return "";
}

function validateDeposit() {
  const payMethod = checked("payMethod");
  if (payMethod !== "direct_deposit" && payMethod !== "check_mail" && payMethod !== "check_pickup") {
    return "Choose how you want to be paid.";
  }
  if (payMethod !== "direct_deposit") return "";
  if (!valueOf("#bank-name")) return "Bank name is required.";
  if (!routingOk(valueOf("#routing-number"))) return "Enter a valid 9-digit routing number.";
  if (!/^\d{4,17}$/.test(valueOf("#account-number").replace(/[\s-]/g, ""))) return "Account number must be 4 to 17 digits.";
  if (!checked("accountType")) return "Choose checking or savings.";
  if (!document.querySelector("#ack-deposit").checked) return "Check the direct-deposit authorization.";
  return "";
}

function validateSignature() {
  if (!document.querySelector("#ack-at-will").checked) return "Check the at-will acknowledgement.";
  if (!document.querySelector("#ack-truthful").checked) return "Check the acknowledgement that your information is true.";
  if (!ink) return "Signature is required.";
  return "";
}

const validators = {
  intro: () => "",
  w4: validateW4,
  w4adjust: validateW4Adjust,
  i9: validateI9,
  deposit: validateDeposit,
  sign: () => "",
};

function countOrZero(id) {
  const raw = document.querySelector(id).value;
  return raw === "" ? 0 : Number(raw);
}

function moneyOrZero(id) {
  const text = valueOf(id).replace(/[$,\s]/g, "");
  return text === "" ? "0" : text;
}

function payPayload() {
  const payMethod = checked("payMethod");
  if (payMethod !== "direct_deposit") return { payMethod };
  return {
    payMethod,
    bankName: valueOf("#bank-name"),
    routingNumber: valueOf("#routing-number"),
    accountNumber: valueOf("#account-number"),
    accountType: checked("accountType"),
    acknowledged: document.querySelector("#ack-deposit").checked === true,
  };
}

function syncPayMethod() {
  const payMethod = checked("payMethod");
  document.querySelector("#deposit-fields").hidden = payMethod !== "direct_deposit";
  const address = document.querySelector("#check-mail-address");
  const showMail = payMethod === "check_mail" && prefill;
  address.hidden = !showMail;
  if (!showMail) return;
  const line2 = prefill.address2 ? `, ${prefill.address2}` : "";
  address.textContent = t("The paper check will be mailed to this address: {address}", {
    address: `${prefill.address1}${line2}, ${prefill.city}, ${prefill.state} ${prefill.zip}`,
  });
}

function payload() {
  const exempt = exemptChecked();
  const claiming = checked("claimDependents") === "yes";
  const citizenship = checked("citizenship");
  const preparerUsed = checked("preparerUsed") === "yes";
  const i9 = {
    dateOfBirth: document.querySelector("#dob").value,
    citizenship,
    workAuthorizationUntil: "",
    document: "none",
    aNumber: "",
    i94Number: "",
    passportNumber: "",
    passportCountry: "",
    preparerUsed,
    preparerFirstName: "",
    preparerLastName: "",
    preparerAddress1: "",
    preparerAddress2: "",
    preparerCity: "",
    preparerState: "",
    preparerZip: "",
    preparerSignature: "",
  };
  if (citizenship === "permanent_resident") {
    i9.document = "a_number";
    i9.aNumber = valueOf("#i9-a-number-resident");
  }
  if (citizenship === "authorized_alien") {
    i9.workAuthorizationUntil = document.querySelector("#i9-until").value;
    i9.document = checked("i9Document");
    if (i9.document === "a_number") i9.aNumber = valueOf("#i9-a-number");
    if (i9.document === "i94") i9.i94Number = valueOf("#i9-i94");
    if (i9.document === "passport") {
      i9.passportNumber = valueOf("#i9-passport");
      i9.passportCountry = valueOf("#i9-country");
    }
  }
  if (preparerUsed) {
    i9.preparerFirstName = valueOf("#preparer-first");
    i9.preparerLastName = valueOf("#preparer-last");
    i9.preparerAddress1 = valueOf("#preparer-address1");
    i9.preparerAddress2 = valueOf("#preparer-address2");
    i9.preparerCity = valueOf("#preparer-city");
    i9.preparerState = valueOf("#preparer-state");
    i9.preparerZip = valueOf("#preparer-zip");
    i9.preparerSignature = valueOf("#preparer-signature");
  }
  const body = {
    firstName: valueOf("#first-name"),
    middleInitial: valueOf("#middle-initial"),
    lastName: valueOf("#last-name"),
    otherLastNames: valueOf("#other-last-names"),
    ssn: valueOf("#ssn"),
    w4: {
      exempt,
      filingStatus: exempt ? "" : checked("filingStatus"),
      step2: exempt ? "none" : checked("step2"),
      claimDependents: !exempt && claiming,
      qualifyingChildren: exempt || !claiming ? 0 : countOrZero("#w4-children"),
      otherDependents: exempt || !claiming ? 0 : countOrZero("#w4-other-dependents"),
      otherCredits: exempt || !claiming ? "0" : moneyOrZero("#w4-other-credits"),
      otherIncome: exempt ? "0" : moneyOrZero("#w4-other-income"),
      deductions: exempt ? "0" : moneyOrZero("#w4-deductions"),
      extraWithholding: exempt ? "0" : moneyOrZero("#w4-extra"),
    },
    i9,
    directDeposit: payPayload(),
    acknowledgements: {
      atWill: document.querySelector("#ack-at-will").checked === true,
      truthful: document.querySelector("#ack-truthful").checked === true,
    },
    signaturePng: signaturePng(),
  };
  if (contactNeeded()) {
    body.address1 = valueOf("#contact-address1");
    body.address2 = valueOf("#contact-address2");
    body.city = valueOf("#contact-city");
    body.state = document.querySelector("#contact-state").value;
    body.zip = valueOf("#contact-zip");
    body.emergency = {
      name: valueOf("#contact-emergency-name"),
      relationship: valueOf("#contact-emergency-relationship"),
      phone: valueOf("#contact-emergency-phone"),
    };
  }
  return body;
}

function advance() {
  const message = validators[STEPS[stepIndex]]();
  if (message) {
    setError(message);
    return;
  }
  showStep(stepIndex + 1);
}

function paintIntro() {
  if (!prefill) return;
  const contact = document.querySelector("#contact-fields");
  contact.hidden = !prefill.needsContact;
  document.querySelector("#w4-address").hidden = Boolean(prefill.needsContact);
  if (prefill.firstName && !valueOf("#first-name")) document.querySelector("#first-name").value = prefill.firstName;
  if (prefill.lastName && !valueOf("#last-name")) document.querySelector("#last-name").value = prefill.lastName;
  document.querySelector("#intro-name").textContent = t("For {name}.", { name: prefill.fullName });
  document.querySelector("#intro-expires").textContent = t("This link expires {when} and works once.", { when: prefill.expiresCentral });
  const line2 = prefill.address2 ? `, ${prefill.address2}` : "";
  document.querySelector("#w4-address").textContent = t("Mailing address from your application: {address}", {
    address: `${prefill.address1}${line2}, ${prefill.city}, ${prefill.state} ${prefill.zip}`,
  });
  syncPayMethod();
}

function renderThanks() {
  if (!thanksData) return;
  if (thanksData.existingEmployee) {
    document.querySelector("#thanks-copy").textContent = t(
      "The office has your packet. Your login stays off until someone approves it. You can close this page.",
    );
    return;
  }
  document.querySelector("#thanks-copy").textContent = t(
    "Thanks. The office recorded your signature at {when}. You can close this page.",
    { when: thanksData.signedCentral || "" },
  );
}

function savePacketDraft() {
  if (!prefill?.needsContact) return;
  const packet = {};
  for (const input of form.querySelectorAll("input, select, textarea")) {
    const key = input.name || input.id;
    if (!key || /ssn|pin|routing|account|password/i.test(key)) continue;
    if (input.type === "radio") {
      if (input.checked) packet[key] = input.value;
      continue;
    }
    if (input.type === "checkbox") {
      packet[key] = input.checked;
      continue;
    }
    if (input.type === "password") continue;
    packet[key] = input.value;
  }
  writeDraft({ packet, step: STEPS[stepIndex] });
}

function restorePacketDraft() {
  const packet = readDraft().packet || {};
  for (const [key, value] of Object.entries(packet)) {
    if (/ssn|pin|routing|account|password/i.test(key)) continue;
    const named = [...form.querySelectorAll(`[name="${CSS.escape(key)}"]`)];
    if (named.length && named[0].type === "radio") {
      const match = named.find((el) => el.value === value);
      if (match) match.checked = true;
      continue;
    }
    const field = named[0] || document.getElementById(key);
    if (!field) continue;
    if (field.type === "checkbox") field.checked = Boolean(value);
    else if ("value" in field) field.value = value ?? "";
  }
  syncExempt();
  syncStep3();
  syncI9();
  syncPayMethod();
}

function showWaiting(needsW9 = false) {
  form.hidden = true;
  stepLabel.hidden = true;
  thanks.hidden = true;
  document.querySelector("#w9-panel").hidden = true;
  document.querySelector("#waiting-panel").hidden = false;
  document.querySelector("#waiting-w9").hidden = !needsW9;
  window.scrollTo(0, 0);
}

let w9Ink = false;
let w9Drawing = false;

function w9Value(id) {
  return document.querySelector(id).value.trim();
}

function setW9FieldError(id, message) {
  const node = document.querySelector(id);
  node.hidden = !message;
  node.textContent = message ? translateError(message) : "";
}

function saveW9Draft() {
  writeDraft({
    w9: {
      legalName: w9Value("#w9-legal"),
      businessName: w9Value("#w9-business"),
      taxClass: document.querySelector("#w9-class").value,
      address1: w9Value("#w9-address1"),
      address2: w9Value("#w9-address2"),
      city: w9Value("#w9-city"),
      state: document.querySelector("#w9-state").value,
      zip: w9Value("#w9-zip"),
      certified: document.querySelector("#w9-certified").checked,
    },
  });
}

function showW9(prefill) {
  const draft = readDraft().w9 || {};
  const source = { ...(prefill || {}), ...draft };
  document.querySelector("#w9-legal").value = source.legalName || "";
  document.querySelector("#w9-business").value = source.businessName || "";
  document.querySelector("#w9-class").value = source.taxClass || "individual";
  document.querySelector("#w9-address1").value = source.address1 || "";
  document.querySelector("#w9-address2").value = source.address2 || "";
  document.querySelector("#w9-city").value = source.city || "";
  document.querySelector("#w9-state").value = source.state || "";
  document.querySelector("#w9-zip").value = source.zip || "";
  document.querySelector("#w9-certified").checked = Boolean(source.certified);
  document.querySelector("#w9-tin").value = "";
  document.querySelector("#w9-date").textContent = new Date().toLocaleDateString();
  form.hidden = true;
  stepLabel.hidden = true;
  thanks.hidden = true;
  document.querySelector("#waiting-panel").hidden = true;
  document.querySelector("#w9-panel").hidden = false;
  linkError.hidden = true;
  fitW9Pad();
  window.scrollTo(0, 0);
}

function fitW9Pad() {
  const panel = document.querySelector("#w9-panel");
  if (panel.hidden) return;
  const canvas = document.querySelector("#w9-signature-pad");
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) {
    requestAnimationFrame(fitW9Pad);
    return;
  }
  if (w9Ink) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#171717";
}

function w9Problems() {
  const tin = w9Value("#w9-tin").replace(/\D/g, "");
  return {
    legal: w9Value("#w9-legal") ? "" : "Legal name is required.",
    address: w9Value("#w9-address1") ? "" : "Street address is required.",
    city: w9Value("#w9-city") ? "" : "City is required.",
    state: document.querySelector("#w9-state").value ? "" : "Choose a state.",
    zip: /^\d{5}(-\d{4})?$/.test(w9Value("#w9-zip")) ? "" : "ZIP code must be a 5-digit ZIP code.",
    tin: /^\d{9}$/.test(tin) ? "" : "TIN must be 9 numbers.",
    certified: document.querySelector("#w9-certified").checked ? "" : "Check the W-9 certification.",
    sign: w9Ink ? "" : "Signature is required.",
  };
}

function paintW9Problems(problems) {
  setW9FieldError("#w9-legal-error", problems.legal);
  setW9FieldError("#w9-address-error", problems.address);
  setW9FieldError("#w9-city-error", problems.city);
  setW9FieldError("#w9-state-error", problems.state);
  setW9FieldError("#w9-zip-error", problems.zip);
  setW9FieldError("#w9-tin-error", problems.tin);
  setW9FieldError("#w9-certified-error", problems.certified);
  setW9FieldError("#w9-sign-error", problems.sign);
}

async function submitW9() {
  saveW9Draft();
  const problems = w9Problems();
  paintW9Problems(problems);
  const error = document.querySelector("#w9-error");
  error.hidden = true;
  document.querySelector("#w9-retry").hidden = true;
  if (Object.values(problems).some(Boolean)) return;
  const button = document.querySelector("#w9-submit");
  button.disabled = true;
  try {
    const response = await fetch("/api/existing-employee/w9", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: readDraft().statusToken,
        legalName: w9Value("#w9-legal"),
        businessName: w9Value("#w9-business"),
        taxClass: document.querySelector("#w9-class").value,
        address1: w9Value("#w9-address1"),
        address2: w9Value("#w9-address2"),
        city: w9Value("#w9-city"),
        state: document.querySelector("#w9-state").value,
        zip: w9Value("#w9-zip"),
        tin: w9Value("#w9-tin"),
        certified: true,
        signaturePng: document.querySelector("#w9-signature-pad").toDataURL("image/png"),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not save the 1099 form.");
    document.querySelector("#w9-tin").value = "";
    writeDraft({ w9Complete: true, submitted: true, w9: {} });
    showWaiting(false);
  } catch (failure) {
    const network = failure instanceof TypeError;
    error.hidden = false;
    error.textContent = network
      ? t("We could not reach the office. Check your connection and try again.")
      : translateError(failure.message || "Could not save the 1099 form.");
    document.querySelector("#w9-retry").hidden = false;
  } finally {
    button.disabled = false;
  }
}

async function resumeAfterPacket() {
  const statusToken = readDraft().statusToken;
  if (!statusToken) return false;
  try {
    const response = await fetch(`/api/existing-employee/status?token=${encodeURIComponent(statusToken)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.packetComplete) return false;
    if (data.w9Complete) {
      writeDraft({ w9Complete: true, submitted: true });
      showWaiting(false);
    } else {
      showW9(data.prefill);
    }
    return true;
  } catch {
    return false;
  }
}

async function submitPacket() {
  if (sending) return;
  const message = validateSignature();
  if (message) {
    setError(message);
    document.querySelector("#packet-retry").hidden = true;
    return;
  }
  sending = true;
  submitButton.disabled = true;
  submitButton.textContent = t("Sending…");
  setError("");
  document.querySelector("#packet-retry").hidden = true;
  try {
    const response = await fetch(`/api/hire/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not send the new-hire packet.");
    thanksData = data;
    if (data.existingEmployee) {
      writeDraft({ packetSubmitted: true, submitted: false, packet: {}, step: "", w9Prefill: data.w9 || null });
      showW9(data.w9);
      return;
    }
    renderThanks();
    form.hidden = true;
    stepLabel.hidden = true;
    thanks.hidden = false;
    window.scrollTo(0, 0);
  } catch (error) {
    const network = error instanceof TypeError;
    setError(network ? "We could not reach the office. Check your connection and try again." : error.message || "Could not send the new-hire packet.");
    document.querySelector("#packet-retry").hidden = false;
    sending = false;
    submitButton.textContent = t("Submit new-hire packet");
    syncSubmit();
  }
}

function syncExempt() {
  const exempt = exemptChecked();
  const filing = document.querySelector("#filing-status");
  filing.disabled = exempt;
  if (exempt) for (const input of filing.querySelectorAll("input")) input.checked = false;
  document.querySelector("#exempt-note").hidden = !exempt;
  document.querySelector("#w4-adjust-fields").hidden = exempt;
}

function syncStep3() {
  document.querySelector("#step3-fields").hidden = checked("claimDependents") !== "yes";
  const children = countOrZero("#w4-children");
  const other = countOrZero("#w4-other-dependents");
  const credits = Number(String(valueOf("#w4-other-credits")).replace(/[$,\s]/g, "")) || 0;
  const total = (Number.isFinite(children) ? children : 0) * 2200 + (Number.isFinite(other) ? other : 0) * 500 + (Number.isFinite(credits) ? credits : 0);
  document.querySelector("#step3-total").textContent = t("Step 3 total: {amount}", {
    amount: total.toLocaleString(undefined, { style: "currency", currency: "USD" }),
  });
}

function syncI9() {
  const citizenship = checked("citizenship");
  document.querySelector("#i9-resident").hidden = citizenship !== "permanent_resident";
  document.querySelector("#i9-authorized").hidden = citizenship !== "authorized_alien";
  const documentKind = checked("i9Document");
  document.querySelector("#i9-doc-a").hidden = documentKind !== "a_number";
  document.querySelector("#i9-doc-i94").hidden = documentKind !== "i94";
  document.querySelector("#i9-doc-passport").hidden = documentKind !== "passport";
  document.querySelector("#preparer-fields").hidden = checked("preparerUsed") !== "yes";
}

for (const select of document.querySelectorAll("select[data-states]")) {
  for (const [code, name] of STATES) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = name;
    select.append(option);
  }
}

document.querySelector("#w4-exempt").addEventListener("change", syncExempt);
for (const id of ["#w4-children", "#w4-other-dependents", "#w4-other-credits"]) {
  document.querySelector(id).addEventListener("input", syncStep3);
}
form.addEventListener("change", (event) => {
  if (event.target.name === "claimDependents") syncStep3();
  if (event.target.name === "citizenship" || event.target.name === "i9Document" || event.target.name === "preparerUsed") syncI9();
  if (event.target.name === "payMethod") {
    syncPayMethod();
    setError("");
  }
});
form.addEventListener("click", (event) => {
  const next = event.target.closest("[data-next]");
  const back = event.target.closest("[data-back]");
  if (next) advance();
  if (back && stepIndex > 0) showStep(stepIndex - 1);
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (stepIndex < STEPS.length - 1) advance();
  else submitPacket();
});
const canvas = document.querySelector("#signature-pad");
const clearButton = document.querySelector("#signature-clear");
const ctx = canvas.getContext("2d");
let ink = false;
let drawing = false;
let ratio = 1;

function syncSubmit() {
  if (sending) return;
  submitButton.disabled = !ink;
}

function fitCanvas() {
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return false;
  ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(rect.width * ratio);
  const height = Math.round(rect.height * ratio);
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#171717";
  if (canvas.width === width && canvas.height === height) {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return true;
  }
  if (ink) return true;
  canvas.width = width;
  canvas.height = height;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#171717";
  return true;
}

function ensurePad() {
  if (!fitCanvas()) requestAnimationFrame(() => fitCanvas());
}

function cssPoint(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function signaturePng() {
  return ink ? canvas.toDataURL("image/png") : "";
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  fitCanvas();
  canvas.setPointerCapture(event.pointerId);
  drawing = true;
  const point = cssPoint(event);
  ctx.beginPath();
  ctx.moveTo(point.x, point.y);
  ctx.lineTo(point.x + 0.01, point.y + 0.01);
  ctx.stroke();
  ink = true;
  syncSubmit();
  event.preventDefault();
}, { passive: false });

canvas.addEventListener("pointermove", (event) => {
  if (!drawing) return;
  const point = cssPoint(event);
  ctx.lineTo(point.x, point.y);
  ctx.stroke();
  ink = true;
  syncSubmit();
  event.preventDefault();
}, { passive: false });

function endStroke(event) {
  if (!drawing) return;
  drawing = false;
  if (event?.pointerId != null && canvas.hasPointerCapture(event.pointerId)) {
    canvas.releasePointerCapture(event.pointerId);
  }
}

canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);

clearButton.addEventListener("click", () => {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
  fitCanvas();
  ctx.beginPath();
  ink = false;
  drawing = false;
  syncSubmit();
});

onLanguageChange(() => {
  applyCopy(document);
  paintStep(stepIndex);
  paintIntro();
  syncStep3();
  if (errorKey) setError(errorKey);
  if (linkError.textContent) linkError.textContent = translateError(linkError.dataset.key || linkError.textContent);
  if (!sending) submitButton.textContent = t("Submit new-hire packet");
  syncSubmit();
  renderThanks();
});

async function boot() {
  applyStatic(document);
  applyCopy(document);
  syncExempt();
  syncSubmit();
  syncStep3();
  syncI9();
  document.querySelector("#link-retry").hidden = true;
  try {
    const response = await fetch(`/api/hire/${encodeURIComponent(token)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "This link is not valid.");
    prefill = data;
    paintIntro();
    if (prefill.needsContact) restorePacketDraft();
    form.hidden = false;
    linkError.hidden = true;
    const savedStep = prefill.needsContact ? STEPS.indexOf(readDraft().step) : 0;
    const start = savedStep > 0 ? savedStep : prefill.needsContact ? 1 : 0;
    showStep(start === STEPS.length - 1 ? STEPS.length - 2 : start);
  } catch (error) {
    if (await resumeAfterPacket()) return;
    const network = error instanceof TypeError;
    linkError.hidden = false;
    linkError.dataset.key = network
      ? "We could not reach the office. Check your connection and try again."
      : error.message || "This link is not valid.";
    linkError.textContent = translateError(linkError.dataset.key);
    document.querySelector("#link-retry").hidden = !network;
    stepLabel.hidden = true;
  }
}

form.addEventListener("input", () => {
  if (prefill?.needsContact) savePacketDraft();
});
form.addEventListener("change", () => {
  if (prefill?.needsContact) savePacketDraft();
});
document.querySelector("#packet-retry").addEventListener("click", () => submitPacket());
document.querySelector("#link-retry").addEventListener("click", () => boot());
document.querySelector("#waiting-check").addEventListener("click", async () => {
  const status = document.querySelector("#waiting-status");
  const error = document.querySelector("#waiting-error");
  error.hidden = true;
  const statusToken = readDraft().statusToken;
  if (!statusToken) {
    error.hidden = false;
    error.textContent = t("Back to sign-in");
    return;
  }
  try {
    const response = await fetch(`/api/existing-employee/status?token=${encodeURIComponent(statusToken)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not set up the login.");
    status.textContent = data.state === "approved"
      ? t("Your login is on. Sign in with your username and PIN.")
      : t("Still waiting. The office has not approved the login yet.");
  } catch (failure) {
    error.hidden = false;
    error.textContent = failure instanceof TypeError
      ? t("We could not reach the office. Check your connection and try again.")
      : translateError(failure.message || "Could not set up the login.");
  }
});

const w9Canvas = document.querySelector("#w9-signature-pad");
w9Canvas.addEventListener("pointerdown", (event) => {
  if (event.pointerType === "mouse" && event.button !== 0) return;
  fitW9Pad();
  w9Canvas.setPointerCapture(event.pointerId);
  w9Drawing = true;
  const rect = w9Canvas.getBoundingClientRect();
  const ctx = w9Canvas.getContext("2d");
  ctx.beginPath();
  ctx.moveTo(event.clientX - rect.left, event.clientY - rect.top);
  ctx.lineTo(event.clientX - rect.left + 0.01, event.clientY - rect.top + 0.01);
  ctx.stroke();
  w9Ink = true;
  event.preventDefault();
}, { passive: false });
w9Canvas.addEventListener("pointermove", (event) => {
  if (!w9Drawing) return;
  const rect = w9Canvas.getBoundingClientRect();
  w9Canvas.getContext("2d").lineTo(event.clientX - rect.left, event.clientY - rect.top);
  w9Canvas.getContext("2d").stroke();
  w9Ink = true;
  event.preventDefault();
}, { passive: false });
function endW9Stroke(event) {
  if (!w9Drawing) return;
  w9Drawing = false;
  if (event?.pointerId != null && w9Canvas.hasPointerCapture(event.pointerId)) w9Canvas.releasePointerCapture(event.pointerId);
}
w9Canvas.addEventListener("pointerup", endW9Stroke);
w9Canvas.addEventListener("pointercancel", endW9Stroke);
document.querySelector("#w9-signature-clear").addEventListener("click", () => {
  const ctx = w9Canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w9Canvas.width, w9Canvas.height);
  ctx.restore();
  w9Ink = false;
  fitW9Pad();
});
document.querySelector("#w9-form").addEventListener("input", () => saveW9Draft());
document.querySelector("#w9-form").addEventListener("submit", (event) => {
  event.preventDefault();
  submitW9();
});
document.querySelector("#w9-retry").addEventListener("click", () => submitW9());
document.querySelector("#w9-later").addEventListener("click", () => {
  saveW9Draft();
  document.querySelector("#w9-tin").value = "";
  showWaiting(true);
});
document.querySelector("#waiting-w9").addEventListener("click", () => {
  showW9(readDraft().w9Prefill || readDraft().w9);
});

boot();
