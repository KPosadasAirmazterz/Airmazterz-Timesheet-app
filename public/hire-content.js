/**
 * Wording for the new-hire packet. Edit this file to change form help,
 * the federal attestations, and the company clauses.
 *
 * OFFICIAL FORM TEXT is copied from the public forms:
 * The contractor 1099 / W-9 screen and USCIS Form I-9, Edition 01/20/25 (expires 05/31/2027).
 * Those sentences stay in English.
 *
 * The company clauses were approved by Patrick Mireles, per Kevin, on Dec 15, 2026.
 * Airmazterz has no employee handbook, so there is no handbook clause.
 */

const DIRECT_DEPOSIT_AUTHORIZATION =
  "I authorize Airmazterz LLC to deposit my pay by ACH to the account I give on this form, and to reverse any deposit made in error. This authorization stays in effect until I revoke it in writing.";

const AT_WILL_ACKNOWLEDGEMENT =
  "I understand that my employment with Airmazterz LLC is at will. Either Airmazterz LLC or I can end the employment at any time, with or without cause, and with or without notice.";

const TRUTHFUL_ACKNOWLEDGEMENT =
  "I acknowledge that the information I gave in this new-hire packet is true.";

export const HIRE_COPY = {
  w9: {
    nameHelp:
      "Use your legal name. Form I-9 Section 1 uses the same name: Last Name (Family Name), First Name (Given Name), and Middle Initial (if any). Other Last Names Used (if any) is the Form I-9 field.",
    addressHelp:
      "This packet uses the mailing address from your application. Form I-9 Section 1 calls these Address (Street Number and Name), Apt. Number (if any), City or Town, State, and ZIP Code.",
    certification:
      "Under penalties of perjury, I certify that this taxpayer number is correct and that I am a U.S. person.",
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
  deposit: {
    authorization: DIRECT_DEPOSIT_AUTHORIZATION,
    agree: "I agree to the direct-deposit authorization above.",
  },
  ack: {
    atWill: AT_WILL_ACKNOWLEDGEMENT,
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
