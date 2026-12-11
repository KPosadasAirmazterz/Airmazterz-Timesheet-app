const STEPS = ["welcome", "position", "questions", "application"];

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

function setError(message) {
  formError.hidden = !message;
  formError.textContent = message || "";
  if (message) formError.scrollIntoView({ block: "nearest" });
}

function checked(name) {
  const input = form.querySelector(`input[name="${name}"]:checked`);
  return input ? input.value : "";
}

function showStep(index) {
  stepIndex = index;
  for (const name of STEPS) {
    document.querySelector(`#step-${name}`).hidden = name !== STEPS[index];
  }
  stepLabel.hidden = false;
  stepLabel.textContent = `Step ${index + 1} of ${STEPS.length}`;
  setError("");
  window.scrollTo(0, 0);
}

function digits(value) {
  const raw = String(value || "").replace(/\D/g, "");
  if (raw.length === 11 && raw.startsWith("1")) return raw.slice(1);
  return raw;
}

function cardValue(card, name) {
  return card.querySelector(`[name="${name}"]`).value.trim();
}

function readCards(root) {
  return [...root.querySelectorAll(".repeat-card")].map((card) => {
    const values = {};
    for (const field of card.querySelectorAll("input, textarea")) values[field.name] = field.value.trim();
    return values;
  });
}

function renumber(root, label) {
  [...root.querySelectorAll(".repeat-card h3")].forEach((heading, index) => {
    heading.textContent = `${label} ${index + 1}`;
  });
}

function addCard(root, templateId, label) {
  const node = document.querySelector(templateId).content.firstElementChild.cloneNode(true);
  root.append(node);
  renumber(root, label);
}

function refreshEmployers() {
  addEmployer.hidden = employers.children.length >= 3;
}

function refreshReferences() {
  const cards = references.querySelectorAll(".repeat-card");
  for (const card of cards) card.querySelector("[data-remove]").hidden = cards.length <= 2;
  addReference.hidden = cards.length >= 3;
}

function validatePosition() {
  if (!positionSelect.value) return "Choose a position.";
  if (positionSelect.value === "Other" && !document.querySelector("#position-other").value.trim()) {
    return "Tell us the other work.";
  }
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
  if (!document.querySelector("#full-name").value.trim()) return "Enter your full name.";
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits(document.querySelector("#phone").value))) {
    return "Enter a 10-digit phone number.";
  }
  const email = document.querySelector("#email").value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid email address.";
  if (!document.querySelector("#city").value.trim()) return "Enter your city.";
  if (!document.querySelector("#state").value) return "Choose a state.";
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
    if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits(row.phone))) {
      return `Enter a 10-digit phone number for reference ${index + 1}.`;
    }
  }
  if (!document.querySelector("#consent").checked) return "Confirm that the information is accurate.";
  return "";
}

function payload() {
  const position = positionSelect.value;
  const body = {
    position,
    yearsExperience: Number(document.querySelector("#years").value),
    ownTools: checked("ownTools"),
    driversLicense: checked("driversLicense"),
    certifications: document.querySelector("#certifications").value.trim(),
    willingToTravel: checked("willingToTravel"),
    preferredLanguage: checked("preferredLanguage"),
    fullName: document.querySelector("#full-name").value.trim(),
    phone: document.querySelector("#phone").value.trim(),
    email: document.querySelector("#email").value.trim(),
    city: document.querySelector("#city").value.trim(),
    state: document.querySelector("#state").value,
    availabilityStart: document.querySelector("#availability").value,
    workHistory: readCards(employers),
    references: readCards(references),
    consent: document.querySelector("#consent").checked === true,
  };
  if (position === "Other") body.positionOther = document.querySelector("#position-other").value.trim();
  return body;
}

function advance() {
  const checks = [() => "", validatePosition, validateQuestions];
  const message = checks[stepIndex]();
  if (message) {
    setError(message);
    return;
  }
  showStep(stepIndex + 1);
}

async function submitApplication() {
  if (sending) return;
  const message = validateApplication();
  if (message) {
    setError(message);
    return;
  }
  sending = true;
  submitButton.disabled = true;
  const label = submitButton.textContent;
  submitButton.textContent = "Sending…";
  setError("");
  try {
    const response = await fetch("/api/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not send the application.");
    const name = document.querySelector("#full-name").value.trim().split(/\s+/)[0] || "there";
    document.querySelector("#thanks-copy").textContent =
      `Thanks, ${name}. We received your application. Someone from Airmazterz may get in touch if there is a fit. This does not mean a job is waiting, and it does not set pay or hours. You can close this page.`;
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

function fillStates() {
  const select = document.querySelector("#state");
  for (const [code, name] of STATES) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = name;
    select.append(option);
  }
}

function bindRepeats(root, label, refresh) {
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button) return;
    button.closest(".repeat-card").remove();
    renumber(root, label);
    refresh();
  });
}

fillStates();
addCard(references, "#reference-template", "Reference");
addCard(references, "#reference-template", "Reference");
refreshReferences();
refreshEmployers();

positionSelect.addEventListener("change", () => {
  otherWrap.hidden = positionSelect.value !== "Other";
});

addEmployer.addEventListener("click", () => {
  if (employers.children.length >= 3) return;
  addCard(employers, "#employer-template", "Employer");
  refreshEmployers();
});

addReference.addEventListener("click", () => {
  if (references.children.length >= 3) return;
  addCard(references, "#reference-template", "Reference");
  refreshReferences();
});

bindRepeats(employers, "Employer", refreshEmployers);
bindRepeats(references, "Reference", refreshReferences);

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

showStep(0);
