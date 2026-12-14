/**
 * Wording for the new-hire packet. Edit this file to change form help,
 * the federal attestations, and the company clauses.
 *
 * OFFICIAL FORM TEXT is copied from the public forms:
 * IRS Form W-4 (2026) and USCIS Form I-9, Edition 01/20/25 (expires 05/31/2027).
 * Those sentences stay in English.
 *
 * Company clauses are plain placeholders. They are not a lawyer's text.
 * Each one is marked LEGAL REVIEW NEEDED. Spanish for these sentences is out of scope.
 */

// LEGAL REVIEW NEEDED
const DIRECT_DEPOSIT_AUTHORIZATION =
  "I authorize Airmazterz LLC to deposit my pay by ACH to the account I give on this form, and to reverse any deposit made in error. This authorization stays in effect until I revoke it in writing.";

// LEGAL REVIEW NEEDED
const AT_WILL_ACKNOWLEDGEMENT =
  "I understand that my employment with Airmazterz LLC is at will. Either Airmazterz LLC or I can end the employment at any time, with or without cause, and with or without notice.";

// LEGAL REVIEW NEEDED
const HANDBOOK_ACKNOWLEDGEMENT =
  "I acknowledge that I received the Airmazterz LLC employee handbook and the policies that go with it.";

// LEGAL REVIEW NEEDED
const TRUTHFUL_ACKNOWLEDGEMENT =
  "I acknowledge that the information I gave in this new-hire packet is true.";

export const LEGAL_REVIEW = [
  { id: "direct-deposit-authorization", text: DIRECT_DEPOSIT_AUTHORIZATION },
  { id: "at-will-employment", text: AT_WILL_ACKNOWLEDGEMENT },
  { id: "handbook-and-policies", text: HANDBOOK_ACKNOWLEDGEMENT },
  { id: "information-is-true", text: TRUTHFUL_ACKNOWLEDGEMENT },
];

export const HIRE_COPY = {
  w4: {
    nameHelp:
      "Form W-4 (2026) Step 1(a) asks for your first name and middle initial, and your last name. Form I-9 Section 1 uses the same name: Last Name (Family Name), First Name (Given Name), and Middle Initial (if any). Other Last Names Used (if any) is the Form I-9 field. Use the name on your Social Security card.",
    addressHelp:
      "Form W-4 Step 1 asks for your address, and your city or town, state, and ZIP code. Form I-9 Section 1 calls these Address (Street Number and Name), Apt. Number (if any), City or Town, State, and ZIP Code. This packet uses the mailing address from your application.",
    ssnHelp:
      "Form W-4 Step 1(b), Social security number. Form I-9 Section 1 calls this U.S. Social Security Number. Does your name match the name on your Social Security card? If not, to make sure you get credit for your earnings, contact SSA at 800-772-1213 or go to www.ssa.gov.",
    filingHelp:
      "Step 1(c). Check only one. Head of household: check only if you are unmarried and pay more than half the costs of keeping up a home for yourself and a qualifying individual. Form W-4 (2026).",
    exemption:
      "I claim exemption from withholding for 2026, and I certify that I meet both of the conditions for exemption for 2026. See Exemption from withholding on page 2 of Form W-4. I understand I will need to submit a new Form W-4 for 2027.",
    step2Help:
      "Complete this step if you (1) hold more than one job at a time, or (2) are married filing jointly and your spouse also works. The correct amount of withholding depends on income earned from all of these jobs. Do only one of the following. Complete Steps 3 and 4(b) on Form W-4 for only one of these jobs. Leave those steps blank on the Form W-4 for the other jobs. Form W-4 (2026).",
    step3Help:
      "If your total income will be $200,000 or less ($400,000 or less if married filing jointly): multiply the number of qualifying children under age 17 by $2,200, multiply the number of other dependents by $500, then add the amount of any other credits. Enter that total here. Form W-4 (2026), Step 3.",
    step4aHelp:
      "(a) Other income (not from jobs). If you want tax withheld for other income you expect this year that will not have withholding, enter the amount here. This may include interest, dividends, and retirement income. Form W-4 (2026).",
    step4bHelp:
      "(b) Deductions. If you expect to claim deductions other than the standard deduction and want to reduce your withholding, use the Deductions Worksheet on page 4 of Form W-4 and enter the result here. If you skip this line, your withholding will be based on the standard deduction.",
    step4cHelp:
      "(c) Extra withholding. Enter any additional tax you want withheld each pay period. Form W-4 (2026).",
    perjury:
      "Under penalties of perjury, I declare that this certificate, to the best of my knowledge and belief, is true, correct, and complete.",
    signatureLine: "Employee's signature (This form is not valid unless you sign it.)",
  },
  i9: {
    sectionHelp:
      "Form I-9, Section 1, Employee Information and Attestation (Edition 01/20/25). Complete and sign Section 1 no later than the first day of employment, but not before accepting a job offer. Your name, address, phone, email, and Social Security number on this packet are the Section 1 fields Last Name (Family Name), First Name (Given Name), Middle Initial (if any), Other Last Names Used (if any), Address (Street Number and Name), Apt. Number (if any), City or Town, State, ZIP Code, U.S. Social Security Number, Employee's Email Address, and Employee's Telephone Number.",
    statusHelp:
      "Check one of the following boxes to attest to your citizenship or immigration status. See page 2 and 3 of the Form I-9 instructions. Edition 01/20/25.",
    preparerHelp:
      "If a preparer and/or translator assisted you in completing Section 1, that person must complete the Preparer and/or Translator Certification on page 3 of Form I-9.",
    attestation:
      "I am aware that federal law provides for imprisonment and/or fines for false statements, or the use of false documents, in connection with the completion of this form. I attest, under penalty of perjury, that this information, including my selection of the box attesting to my citizenship or immigration status, is true and correct.",
    signatureLine: "Signature of Employee. Form I-9, Section 1.",
  },
  reviewBanner:
    "Placeholder. A lawyer or Patrick must replace this wording before a real hire. This is not legal text.",
  deposit: {
    authorization: DIRECT_DEPOSIT_AUTHORIZATION,
    agree: "I agree to the direct-deposit authorization above.",
  },
  ack: {
    atWill: AT_WILL_ACKNOWLEDGEMENT,
    handbook: HANDBOOK_ACKNOWLEDGEMENT,
    truthful: TRUTHFUL_ACKNOWLEDGEMENT,
  },
};

export function copyText(pathKey) {
  const parts = String(pathKey || "").split(".");
  let node = HIRE_COPY;
  for (const part of parts) {
    if (!node || typeof node !== "object" || !Object.prototype.hasOwnProperty.call(node, part)) return null;
    node = node[part];
  }
  return typeof node === "string" ? node : null;
}

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function fillHirePage(html) {
  return String(html).replace(
    /<([a-zA-Z][\w:-]*)([^>]*\sdata-copy="([^"]+)"[^>]*)>\s*<\/\1>/g,
    (full, tag, attrs, key) => {
      const text = copyText(key);
      if (text == null) return full;
      return `<${tag}${attrs}>${escapeHtml(text)}</${tag}>`;
    },
  );
}

export function applyCopy(root) {
  if (!root?.querySelectorAll) return;
  for (const node of root.querySelectorAll("[data-copy]")) {
    const text = copyText(node.getAttribute("data-copy"));
    if (text != null) node.textContent = text;
  }
}
