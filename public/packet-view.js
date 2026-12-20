import { getLang, t, translateError } from "./packet-i18n.js";
import { applyTradeValue, bindTradeOther, fillTradeSelect } from "./shared/trades.js";

const FILING = {
  single: "Single or Married filing separately",
  married_joint: "Married filing jointly or Qualifying surviving spouse",
  head: "Head of household",
};

const STEP2 = {
  none: "Skip Step 2",
  estimator: "(a) Use the estimator at www.irs.gov/W4App",
  worksheet: "(b) Use the Multiple Jobs Worksheet on page 3 and enter the result in Step 4(c)",
  two_jobs: "(c) Only two jobs total. Check this box, and do the same on Form W-4 for the other job.",
};

const CITIZENSHIP = {
  citizen: "1. A citizen of the United States",
  noncitizen_national: "2. A noncitizen national of the United States (See Instructions.)",
  permanent_resident: "3. A lawful permanent resident (Enter USCIS or A-Number.)",
  authorized_alien: "4. An alien authorized to work until (expiration date, if any)",
};

const DOCUMENT = {
  none: "Not on this form",
  a_number: "USCIS A-Number",
  i94: "Form I-94 Admission Number",
  passport: "Foreign Passport Number and Country of Issuance",
};

const ACCOUNT = {
  checking: "Checking",
  savings: "Savings",
};

function payMethodLine(method) {
  if (method === "check_mail") return t("Pay method: Check by mail");
  if (method === "check_pickup") return t("Pay method: Check pickup at office");
  return t("Pay method: Direct deposit");
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function money(cents) {
  const locale = getLang() === "es" ? "es-US" : "en-US";
  return (Number(cents) / 100).toLocaleString(locale, { style: "currency", currency: "USD" });
}

function term(label, value) {
  const wrap = el("div");
  wrap.append(el("dt", null, t(label)), el("dd", null, value || "—"));
  return wrap;
}

function addSecret(parent, label, masked, field, onReveal) {
  if (!masked) return;
  const block = el("div", "secret-block");
  const line = el("div", "mask-line");
  const value = el("span", "sensitive-value", masked);
  const button = el("button", "ghost");
  button.type = "button";
  let shown = false;
  const paint = () => {
    button.textContent = t(shown ? "Hide {label}" : "Show {label}", { label: t(label) });
  };
  paint();
  button.addEventListener("click", async () => {
    if (shown) {
      value.textContent = masked;
      shown = false;
      paint();
      return;
    }
    button.disabled = true;
    try {
      value.textContent = await onReveal(field);
      shown = true;
      paint();
    } catch (error) {
      value.textContent = masked;
      shown = false;
      paint();
      block.append(el("p", "form-error", translateError(error.message || "Could not show that number.")));
    } finally {
      button.disabled = false;
    }
  });
  line.append(value, button);
  block.append(el("p", "hint", t(label)), line);
  parent.append(block);
}

function field(label, control) {
  const wrap = el("label", "packet-edit-field");
  wrap.append(el("span", null, t(label)), control);
  return wrap;
}

function input(name, value, extra = {}) {
  const node = document.createElement(extra.tag || "input");
  node.name = name;
  node.value = value || "";
  if (extra.maxLength) node.maxLength = extra.maxLength;
  if (extra.type) node.type = extra.type;
  node.autocomplete = "off";
  return node;
}

function reviewPayload(form) {
  const trade = form.querySelector("[name=trade]").value;
  return {
    firstName: form.querySelector("[name=firstName]").value.trim(),
    middleInitial: form.querySelector("[name=middleInitial]").value.trim(),
    lastName: form.querySelector("[name=lastName]").value.trim(),
    otherLastNames: form.querySelector("[name=otherLastNames]").value.trim(),
    address1: form.querySelector("[name=address1]").value.trim(),
    address2: form.querySelector("[name=address2]").value.trim(),
    city: form.querySelector("[name=city]").value.trim(),
    state: form.querySelector("[name=state]").value.trim(),
    zip: form.querySelector("[name=zip]").value.trim(),
    phone: form.querySelector("[name=phone]").value.trim(),
    email: form.querySelector("[name=email]").value.trim(),
    trade,
    tradeOther: form.querySelector("[name=tradeOther]").value.trim(),
    businessName: form.querySelector("[name=businessName]")?.value.trim() || "",
    taxClass: form.querySelector("[name=taxClass]")?.value || "",
    emergencyName: form.querySelector("[name=emergencyName]").value.trim(),
    emergencyRelationship: form.querySelector("[name=emergencyRelationship]").value.trim(),
    emergencyPhone: form.querySelector("[name=emergencyPhone]").value.trim(),
    markDone: true,
  };
}

export function renderPacket(parent, packet, { onReveal, onSave } = {}) {
  parent.replaceChildren();
  const card = el("article", "card packet-card");
  card.append(el("h2", null, t("New-hire packet")));
  if (packet.reviewed) {
    card.append(el(
      "p",
      "banner success packet-status",
      t("Finalized · Reviewed by {name} on {when}", {
        name: packet.reviewedBy || t("the office"),
        when: packet.reviewedCentral || "",
      }),
    ));
  } else {
    card.append(el("p", "hint packet-status", t("Waiting for office review")));
  }
  if (packet.signaturePng) {
    const img = document.createElement("img");
    img.className = "signature-image";
    img.alt = t("Employee's signature");
    img.src = packet.signaturePng;
    card.append(img);
  }
  card.append(el("p", "hint", t("Recorded {when}", { when: packet.signedCentral })));
  card.append(el(
    "p",
    "hint",
    t("This signature covers the 1099 / W-9, Form I-9 Section 1, direct deposit, and the acknowledgements."),
  ));
  card.append(el(
    "p",
    null,
    t("ID documents were not collected. Section 2 happens after a hire."),
  ));

  const facts = el("dl", "detail-list");
  const address = [packet.address.line1, packet.address.line2, `${packet.address.city}, ${packet.address.state} ${packet.address.zip}`]
    .filter(Boolean)
    .join(", ");
  facts.append(
    term("Legal name", packet.legalName),
    term("Other last names", packet.otherLastNames),
    term("Mailing address", address),
    term("Phone", packet.phone),
    term("Email", packet.email),
    term("Trade / profession", packet.trade ? t(packet.trade) : ""),
  );
  card.append(facts);

  if (onSave) {
    const form = el("form", "stack packet-edit");
    form.append(el("h3", null, t("Edit packet")));
    const trade = document.createElement("select");
    trade.name = "trade";
    fillTradeSelect(trade, { translate: t });
    const tradeOther = input("tradeOther", packet.tradeOther, { maxLength: 80 });
    const tradeWrap = el("div");
    tradeWrap.hidden = true;
    tradeWrap.append(field("Other trade", tradeOther));
    applyTradeValue(trade, tradeOther, tradeWrap, packet.tradeChoice === "Other" ? packet.tradeOther || packet.trade : packet.tradeChoice || packet.trade);
    bindTradeOther(trade, tradeWrap);
    const taxClass = document.createElement("select");
    taxClass.name = "taxClass";
    for (const [value, label] of [
      ["individual", "Individual / sole proprietor"],
      ["llc", "LLC"],
      ["c_corp", "C Corporation"],
      ["s_corp", "S Corporation"],
      ["partnership", "Partnership"],
    ]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = t(label);
      taxClass.append(option);
    }
    taxClass.value = packet.w9?.taxClass || "individual";
    form.append(
      field("First name", input("firstName", packet.firstName, { maxLength: 40 })),
      field("Middle initial", input("middleInitial", packet.middleInitial, { maxLength: 1 })),
      field("Last name", input("lastName", packet.lastName, { maxLength: 40 })),
      field("Other last names", input("otherLastNames", packet.otherLastNames, { maxLength: 80 })),
      field("Street address", input("address1", packet.address.line1, { maxLength: 80 })),
      field("Apartment", input("address2", packet.address.line2, { maxLength: 40 })),
      field("City", input("city", packet.address.city, { maxLength: 60 })),
      field("State", input("state", packet.address.state, { maxLength: 2 })),
      field("ZIP code", input("zip", packet.address.zip, { maxLength: 10 })),
      field("Phone", input("phone", packet.phone, { maxLength: 20, type: "tel" })),
      field("Email", input("email", packet.email, { maxLength: 120, type: "email" })),
      field("Trade / profession", trade),
      tradeWrap,
      field("Business name", input("businessName", packet.w9?.businessName || "", { maxLength: 80 })),
      field("Tax classification", taxClass),
      field("Emergency contact name", input("emergencyName", packet.emergency.name, { maxLength: 80 })),
      field("Relationship", input("emergencyRelationship", packet.emergency.relationship, { maxLength: 40 })),
      field("Emergency contact phone", input("emergencyPhone", packet.emergency.phone, { maxLength: 20, type: "tel" })),
    );
    const save = el("button", "primary-dark", t("Save & mark done"));
    save.type = "submit";
    const status = el("p", "hint packet-save-status");
    form.append(save, status);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      status.textContent = t("Saving...");
      try {
        const saved = await onSave(reviewPayload(form));
        status.textContent = t("Saved. This packet is marked done.");
        if (saved) renderPacket(parent, saved, { onReveal, onSave });
      } catch (error) {
        status.textContent = translateError(error.message || "Could not save that packet.");
        save.disabled = false;
      }
    });
    card.append(form);
  }

  if (packet.w9) {
    card.append(el("h3", null, t("1099 / W-9")));
    const w9 = el("dl", "detail-list");
    w9.append(
      term("Legal name", packet.w9.legalName),
      term("Business name", packet.w9.businessName),
      term("Tax classification", t(packet.w9.taxClassLabel || packet.w9.taxClass || "Not entered")),
      term("W-9 certification", packet.w9.certified ? t("Yes") : t("No")),
    );
    card.append(w9);
    if (packet.w9.tinMasked) addSecret(card, "Social Security number, ITIN, or EIN", packet.w9.tinMasked, "ssn", onReveal);
    else card.append(el("p", "hint", t("Social Security number, ITIN, or EIN: not entered")));
  } else if (packet.w4) {
    card.append(el("h3", null, t("Form W-4 ({revision})", { revision: packet.w4.revision })));
    const w4 = el("dl", "detail-list");
    w4.append(
      term("Filing status", packet.w4.filingStatus ? t(FILING[packet.w4.filingStatus] || packet.w4.filingStatus) : t("Not entered")),
      term("Exempt from withholding", packet.w4.exempt ? t("Yes") : t("No")),
      term("Step 2", t(STEP2[packet.w4.step2] || packet.w4.step2)),
      term("Qualifying children under age 17", String(packet.w4.qualifyingChildren)),
      term("Other dependents", String(packet.w4.otherDependents)),
      term("Other credits", money(packet.w4.otherCreditsCents)),
      term("Step 3 total", money(packet.w4.step3TotalCents)),
      term("Other income", money(packet.w4.otherIncomeCents)),
      term("Deductions", money(packet.w4.deductionsCents)),
      term("Extra withholding", money(packet.w4.extraWithholdingCents)),
    );
    card.append(w4);
    addSecret(card, "Social Security number", packet.w4.ssnMasked, "ssn", onReveal);
  }

  card.append(el("h3", null, t("Form I-9, Section {section} ({revision})", {
    section: packet.i9.section,
    revision: packet.i9.revision,
  })));
  const i9 = el("dl", "detail-list");
  i9.append(
    term("Citizenship or immigration status", t(CITIZENSHIP[packet.i9.citizenship] || packet.i9.citizenship)),
    term("Work authorization until", packet.i9.workAuthorizationUntil || t("Not entered")),
    term("Section 1 number", t(DOCUMENT[packet.i9.document] || packet.i9.document)),
    term("Passport country", packet.i9.passportCountry),
    term("Preparer or translator", packet.i9.preparerUsed ? packet.i9.preparerName : t("No")),
  );
  if (packet.i9.preparerUsed) {
    i9.append(term("Preparer address", packet.i9.preparerAddress));
    i9.append(term("Preparer signature", packet.i9.preparerSignature));
  }
  card.append(i9);
  addSecret(card, "Date of birth", packet.i9.dateOfBirthMasked, "dateOfBirth", onReveal);
  addSecret(card, "A-Number", packet.i9.aNumberMasked, "aNumber", onReveal);
  addSecret(card, "I-94 number", packet.i9.i94Masked, "i94Number", onReveal);
  addSecret(card, "Foreign passport number", packet.i9.passportMasked, "passportNumber", onReveal);

  card.append(el("h3", null, t("Direct deposit")));
  const payMethod = packet.directDeposit?.payMethod || "direct_deposit";
  card.append(el("p", null, payMethodLine(payMethod)));
  if (payMethod !== "direct_deposit") {
    card.append(el("p", null, t("Direct deposit: not set up")));
  } else {
    const deposit = el("dl", "detail-list");
    deposit.append(
      term("Bank name", packet.directDeposit.bankName),
      term("Account type", t(ACCOUNT[packet.directDeposit.accountType] || packet.directDeposit.accountType)),
      term("Direct-deposit authorization accepted", packet.directDeposit.acknowledged ? t("Yes") : t("No")),
    );
    card.append(deposit);
    addSecret(card, "Routing number", packet.directDeposit.routingMasked, "routingNumber", onReveal);
    addSecret(card, "Account number", packet.directDeposit.accountMasked, "accountNumber", onReveal);
  }
  const acks = el("dl", "detail-list");
  acks.append(
    term("At-will acknowledgement", packet.acknowledgements?.atWill ? t("Yes") : t("No")),
    term("Information is true acknowledgement", packet.acknowledgements?.truthful ? t("Yes") : t("No")),
  );
  card.append(acks);

  card.append(el("h3", null, t("Emergency contact")));
  const emergency = el("dl", "detail-list");
  emergency.append(
    term("Name", packet.emergency.name),
    term("Relationship", packet.emergency.relationship),
    term("Phone", packet.emergency.phone),
  );
  card.append(emergency);

  parent.append(card);
}
