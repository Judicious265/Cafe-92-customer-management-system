/**
 * Normalise a Malawi mobile number to E.164 (+265XXXXXXXXX), or return null.
 * Accepts: 0999123456, 999123456, 265999123456, +265 999 123 456, (0)999-123-456.
 * Only mobile ranges (starting 8 or 9 after the country code) are accepted because
 * the number is used to receive SMS codes.
 */
export function normalizeMalawiPhone(input: string): string | null {
  let s = input.trim().replace(/[\s\-().]/g, "");
  if (s.startsWith("+")) s = s.slice(1);
  else if (s.startsWith("00")) s = s.slice(2);

  if (s.startsWith("265")) s = s.slice(3);
  else if (s.startsWith("0")) s = s.slice(1);

  if (!/^[89]\d{8}$/.test(s)) return null;
  return `+265${s}`;
}

/** Mask for display and logs: +265 99* *** *56 */
export function maskPhone(e164: string): string {
  if (e164.length < 8) return "***";
  return `${e164.slice(0, 6)}***${e164.slice(-2)}`;
}
