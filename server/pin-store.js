import { decryptString, encryptString } from "./field-crypto.js";
import { isTrivialPin, newPinError, randomPin } from "../public/shared/pin.js";

export const NOT_VIEWABLE = "Not viewable – set a new PIN to view";

export { isTrivialPin, newPinError, randomPin };

export function sealPin(pin) {
  try {
    return encryptString(String(pin));
  } catch (error) {
    if (error?.status === 503) {
      const wrapped = new Error("The office cannot store a PIN yet.");
      wrapped.status = 503;
      throw wrapped;
    }
    throw error;
  }
}

export function openPin(payload) {
  if (typeof payload !== "string" || !payload) return null;
  return decryptString(payload);
}
