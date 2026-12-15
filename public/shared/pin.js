const PIN_RE = /^\d{6,8}$/;

/** All one digit, or a straight run such as 123456 or 654321. Wrapping (901234) is not a straight run. */
export function isTrivialPin(pin) {
  if (typeof pin !== "string" || !PIN_RE.test(pin)) return false;
  if (/^(\d)\1+$/.test(pin)) return true;
  const digits = [...pin].map((char) => Number(char));
  let ascending = true;
  let descending = true;
  for (let index = 1; index < digits.length; index += 1) {
    if (digits[index] !== digits[index - 1] + 1) ascending = false;
    if (digits[index] !== digits[index - 1] - 1) descending = false;
  }
  return ascending || descending;
}

/**
 * Six-digit PIN from crypto.getRandomValues.
 * Values that would bias the modulo are discarded, then trivial PINs are discarded.
 */
export function randomPin() {
  const range = 1_000_000;
  const limit = Math.floor(0x1_0000_0000 / range) * range;
  const buffer = new Uint32Array(1);
  for (let attempt = 0; attempt < 64; attempt += 1) {
    crypto.getRandomValues(buffer);
    if (buffer[0] >= limit) continue;
    const pin = String(buffer[0] % range).padStart(6, "0");
    if (!isTrivialPin(pin)) return pin;
  }
  throw new Error("Could not generate a PIN.");
}

/** Rules for a self-service new PIN. Admins may type any 6–8 digit PIN. */
export function newPinError(pin, current) {
  if (typeof pin !== "string" || !PIN_RE.test(pin)) return "PIN must be 6 to 8 digits.";
  if (isTrivialPin(pin)) return "Choose a PIN that is not too easy to guess.";
  if (typeof current === "string" && pin === current) {
    return "Choose a new PIN that is different from the current one.";
  }
  return null;
}
