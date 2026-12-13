import { applyStatic, onLanguageChange, t, translateError } from "./packet-i18n.js";

const STEPS = ["welcome", "position", "questions", "application", "w4", "w4adjust", "i9", "deposit", "emergency", "sign"];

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

const form = document.querySelector("#apply-form");
const formError = document.querySelector("#form-error");
const stepLabel = document.querySelector("#step-label");
const thanks = document.querySelector("#step-thanks");
const positionSelect = document.querySelector("#position");
const otherWrap = document.querySelector("#other-wrap");
const employers = document.querySelector("#employers");
const references = document.querySelector("#references");
const addEmployer = document.querySelector("#add-employer");
const addReference = document.querySelector("#add-reference");
const submitButton = document.querySelector("#submit-application");

let stepIndex = 0;
let sending = false;
let errorKey = "";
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
  for (const name of STEPS) {
    document.querySelector(`#step-${name}`).hidden = name !== STEPS[index];
  }
  stepLabel.hidden = false;
  stepLabel.textContent = t("Step {current} of {total}", { current: index + 1, total: STEPS.length });
  if (scroll) window.scrollTo(0, 0);
}

function showStep(index) {
  setError("");
  paintStep(index, { scroll: true });
}

function digits(value) {
  const raw = String(value || "").replace(/\D/g, "");
  if (raw.length === 11 && raw.startsWith("1")) return raw.slice(1);
  return raw;
}

function phoneOk(value) {
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits(value));
}

function readCards(root) {
  return [...root.querySelectorAll(".repeat-card")].map((card) => {
    const values = {};
    for (const field of card.querySelectorAll("input, textarea")) values[field.name] = field.value.trim();
    return values;
  });
}

function renumber(root, labelKey) {
  [...root.querySelectorAll(".repeat-card")].forEach((card, index) => {
    card.querySelector("h3").textContent = t(labelKey, { n: index + 1 });
  });
}

function addCard(root, templateId, labelKey) {
  const node = document.querySelector(templateId).content.firstElementChild.cloneNode(true);
  root.append(node);
  applyStatic(node);
  renumber(root, labelKey);
}

function refreshEmployers() {
  addEmployer.hidden = employers.children.length >= 3;
}

function refreshReferences() {
  const cards = references.querySelectorAll(".repeat-card");
  for (const card of cards) card.querySelector("[data-remove]").hidden = cards.length <= 2;
  addReference.hidden = cards.length >= 3;
}

function routingOk(value) {
  if (!/^\d{9}$/.test(value) || value === "000000000") return false;
  const d = value.split("").map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0;
}

function ssnDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function ssnOk(value) {
  const ssn = ssnDigits(value);
  if (!/^\d{9}$/.test(ssn)) return "Enter a 9-digit Social Security number.";
  const area = ssn.slice(0, 3);
  const group = ssn.slice(3, 5);
  const serial = ssn.slice(5);
  if (area === "000" || area === "666" || area.startsWith("9") || group === "00" || serial === "0000") {
    return "Enter a valid Social Security number.";
  }
  return "";
}

function moneyOk(value) {
  const text = String(value ?? "").replace(/[$,\s]/g, "");
  if (text === "") return true;
  return /^\d+(\.\d{1,2})?$/.test(text);
}

function legalName() {
  return [valueOf("#first-name"), valueOf("#middle-initial"), valueOf("#last-name")].filter(Boolean).join(" ");
}

function validatePosition() {
  if (!positionSelect.value) return "Choose a position.";
  if (positionSelect.value === "Other" && !valueOf("#position-other")) return "Tell us the other work.";
  return "";
}

function validateQuestions() {
  const years = document.querySelector("#years").value;
  if (years === "" || !Number.isInteger(Number(years)) || Number(years) < 0 || Number(years) > 60) {
    return "Enter years of experience as a whole number from 0 to 60.";
  }
  if (!checked("ownTools")) return "Say whether you have your own tools.";
  if (!checked("driversLicense")) return "Say whether you have a valid driver's license and reliable transportation.";
  if (!checked("willingToTravel")) return "Say whether you are willing to travel.";
  if (!checked("preferredLanguage")) return "Choose English or Spanish.";
  return "";
}

function validateApplication() {
  if (!valueOf("#first-name")) return "First name is required.";
  if (valueOf("#middle-initial") && !/^[A-Za-z]$/.test(valueOf("#middle-initial"))) return "Middle initial is invalid.";
  if (!valueOf("#last-name")) return "Last name is required.";
  if (!phoneOk(valueOf("#phone"))) return "Phone must be a 10-digit US phone number.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valueOf("#email"))) return "Enter a valid email address.";
  if (!valueOf("#address1")) return "Street address is required.";
  if (!valueOf("#city")) return "City is required.";
  if (!valueOf("#state")) return "Choose a state.";
  if (!/^\d{5}(-\d{4})?$/.test(valueOf("#zip"))) return "ZIP code must be a 5-digit ZIP code.";
  if (!document.querySelector("#availability").value) return "Choose the date you can start.";
  for (const [index, row] of readCards(employers).entries()) {
    if (!row.company || !row.role || !row.dates || !row.duties) {
      return `Finish every field for employer ${index + 1}, or remove that employer.`;
    }
  }
  const people = readCards(references);
  if (people.length < 2) return "Add at least two references.";
  for (const [index, row] of people.entries()) {
    if (!row.name || !row.relationship || !row.company) return `Finish reference ${index + 1}.`;
    if (!phoneOk(row.phone)) return `Enter a 10-digit phone number for reference ${index + 1}.`;
  }
  if (!document.querySelector("#consent").checked) return "Confirm that the information is accurate.";
  return "";
}

function exemptChecked() {
  return document.querySelector("#w4-exempt").checked;
}

function validateW4() {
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
  if (preparer === "yes") {
    if (!valueOf("#preparer-first") || !valueOf("#preparer-last") || !valueOf("#preparer-address1") || !valueOf("#preparer-city") || !valueOf("#preparer-state") || !valueOf("#preparer-zip") || !valueOf("#preparer-signature")) {
      return "Preparer first name is required.";
    }
  }
  return "";
}

function validateDeposit() {
  if (!valueOf("#bank-name")) return "Bank name is required.";
  if (!routingOk(valueOf("#routing-number"))) return "Enter a valid 9-digit routing number.";
  const account = valueOf("#account-number").replace(/[\s-]/g, "");
  if (!/^\d{4,17}$/.test(account)) return "Account number must be 4 to 17 digits.";
  if (!checked("accountType")) return "Choose checking or savings.";
  if (!document.querySelector("#ack-deposit").checked) return "Check the direct-deposit placeholder.";
  return "";
}

function validateEmergency() {
  if (!valueOf("#emergency-name")) return "Emergency contact name is required.";
  if (!valueOf("#emergency-relationship")) return "Emergency contact relationship is required.";
  if (!phoneOk(valueOf("#emergency-phone"))) return "Emergency contact phone must be a 10-digit US phone number.";
  return "";
}

function validateSignature() {
  if (!document.querySelector("#ack-packet").checked) return "Check the acknowledgement placeholder.";
  const signature = valueOf("#signature");
  if (!signature || !/[A-Za-z]/.test(signature)) return "Type your name as your signature.";
  const lastName = valueOf("#last-name");
  if (lastName && !signature.toLowerCase().includes(lastName.toLowerCase())) {
    return "The signature must include your legal last name.";
  }
  return "";
}

const validators = {
  welcome: () => "",
  position: validatePosition,
  questions: validateQuestions,
  application: validateApplication,
  w4: validateW4,
  w4adjust: validateW4Adjust,
  i9: validateI9,
  deposit: validateDeposit,
  emergency: validateEmergency,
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

function payload() {
  const position = positionSelect.value;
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
    position,
    yearsExperience: Number(document.querySelector("#years").value),
    ownTools: checked("ownTools"),
    driversLicense: checked("driversLicense"),
    certifications: document.querySelector("#certifications").value.trim(),
    willingToTravel: checked("willingToTravel"),
    preferredLanguage: checked("preferredLanguage"),
    fullName: legalName(),
    phone: valueOf("#phone"),
    email: valueOf("#email"),
    city: valueOf("#city"),
    state: valueOf("#state"),
    availabilityStart: document.querySelector("#availability").value,
    workHistory: readCards(employers),
    references: readCards(references),
    consent: document.querySelector("#consent").checked === true,
    packet: {
      firstName: valueOf("#first-name"),
      middleInitial: valueOf("#middle-initial"),
      lastName: valueOf("#last-name"),
      otherLastNames: valueOf("#other-last-names"),
      address1: valueOf("#address1"),
      address2: valueOf("#address2"),
      city: valueOf("#city"),
      state: valueOf("#state"),
      zip: valueOf("#zip"),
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
      directDeposit: {
        bankName: valueOf("#bank-name"),
        routingNumber: valueOf("#routing-number"),
        accountNumber: valueOf("#account-number"),
        accountType: checked("accountType"),
        acknowledged: document.querySelector("#ack-deposit").checked === true,
      },
      emergency: {
        name: valueOf("#emergency-name"),
        relationship: valueOf("#emergency-relationship"),
        phone: valueOf("#emergency-phone"),
      },
      signature: valueOf("#signature"),
      packetAcknowledged: document.querySelector("#ack-packet").checked === true,
    },
  };
  if (position === "Other") body.positionOther = valueOf("#position-other");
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

function renderThanks() {
  if (!thanksData) return;
  const name = valueOf("#first-name") || t("there");
  document.querySelector("#thanks-copy").textContent = t(
    "Thanks, {name}. We received your application and new-hire paperwork. The office recorded your signature at {when}. Someone from Airmazterz may get in touch if there is a fit. This does not mean a job is waiting, and it does not set your pay or your hours. You can close this page.",
    { name, when: thanksData.signedCentral || "" },
  );
}

async function submitApplication() {
  if (sending) return;
  const message = validateSignature();
  if (message) {
    setError(message);
    return;
  }
  sending = true;
  submitButton.disabled = true;
  const label = t("Submit application");
  submitButton.textContent = t("Sending…");
  setError("");
  try {
    const response = await fetch("/api/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not send the application.");
    thanksData = data;
    renderThanks();
    form.hidden = true;
    stepLabel.hidden = true;
    thanks.hidden = false;
    window.scrollTo(0, 0);
  } catch (error) {
    setError(error.message || "Could not send the application.");
    sending = false;
    submitButton.disabled = false;
    submitButton.textContent = label;
  }
}

function fillStates(select) {
  for (const [code, name] of STATES) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = name;
    select.append(option);
  }
}

function syncExempt() {
  const exempt = exemptChecked();
  const filing = document.querySelector("#filing-status");
  filing.disabled = exempt;
  if (exempt) {
    for (const input of filing.querySelectorAll("input")) input.checked = false;
  }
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

function bindRepeats(root, labelKey, refresh) {
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button || !root.contains(button)) return;
    button.closest(".repeat-card").remove();
    renumber(root, labelKey);
    refresh();
  });
}

for (const select of document.querySelectorAll("select[data-states]")) fillStates(select);
addCard(references, "#reference-template", "Reference {n}");
addCard(references, "#reference-template", "Reference {n}");
refreshReferences();
refreshEmployers();
applyStatic(document);

positionSelect.addEventListener("change", () => {
  otherWrap.hidden = positionSelect.value !== "Other";
});

addEmployer.addEventListener("click", () => {
  if (employers.children.length >= 3) return;
  addCard(employers, "#employer-template", "Employer {n}");
  refreshEmployers();
});

addReference.addEventListener("click", () => {
  if (references.children.length >= 3) return;
  addCard(references, "#reference-template", "Reference {n}");
  refreshReferences();
});

bindRepeats(employers, "Employer {n}", refreshEmployers);
bindRepeats(references, "Reference {n}", refreshReferences);

document.querySelector("#w4-exempt").addEventListener("change", syncExempt);
for (const id of ["#w4-children", "#w4-other-dependents", "#w4-other-credits"]) {
  document.querySelector(id).addEventListener("input", syncStep3);
}
form.addEventListener("change", (event) => {
  if (event.target.name === "claimDependents") syncStep3();
  if (event.target.name === "citizenship" || event.target.name === "i9Document" || event.target.name === "preparerUsed") {
    syncI9();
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
  else submitApplication();
});

onLanguageChange(() => {
  paintStep(stepIndex);
  renumber(employers, "Employer {n}");
  renumber(references, "Reference {n}");
  syncStep3();
  if (errorKey) setError(errorKey);
  if (!submitButton.disabled) submitButton.textContent = t("Submit application");
  renderThanks();
});

syncExempt();
syncStep3();
syncI9();
showStep(0);
