// Pure validation helpers shared by the server actions. Each returns an error message or null.

const NICKNAME_RE = /^[A-Za-z0-9_.-]{3,20}$/;

export function validateNickname(nickname: string): string | null {
  if (!NICKNAME_RE.test(nickname)) {
    return "Use 3 to 20 letters, numbers, dots, dashes or underscores (no spaces).";
  }
  return null;
}

const WEAK_PINS = new Set([
  "000000", "111111", "222222", "333333", "444444", "555555", "666666", "777777", "888888", "999999",
  "123456", "654321", "123123", "121212", "112233", "123321", "696969", "159753", "012345", "234567",
  "345678", "456789", "567890", "987654", "00000000", "12345678", "87654321", "11111111",
]);

const COMMON_PASSWORDS = new Set([
  "password", "password1", "12345678", "123456789", "qwertyui", "qwerty123", "iloveyou", "11111111",
  "letmein1", "welcome1", "admin123", "cafe92cafe92",
]);

export function isPin(secret: string): boolean {
  return /^\d+$/.test(secret);
}

/**
 * A secret is either a PIN (6 to 8 digits) or a password (8 to 128 characters).
 * PINs are low-entropy by nature, so the server also applies attempt limits and lockouts.
 */
export function validateSecret(secret: string, nickname?: string): string | null {
  if (isPin(secret)) {
    if (secret.length < 6 || secret.length > 8) return "A PIN must be 6 to 8 digits.";
    if (WEAK_PINS.has(secret)) return "That PIN is too easy to guess. Choose a less obvious one.";
    return null;
  }
  if (secret.length < 8) return "A password must be at least 8 characters, or use a 6 to 8 digit PIN.";
  if (secret.length > 128) return "That password is too long (128 characters at most).";
  const lower = secret.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return "That password is too common. Choose another.";
  if (nickname && lower.includes(nickname.toLowerCase()) && nickname.length >= 3) {
    return "Your password should not contain your nickname.";
  }
  return null;
}

export function validatePreferredName(name: string): string | null {
  if (name.length > 40) return "Keep your preferred name to 40 characters or fewer.";
  if (/[\u0000-\u001f<>]/.test(name)) return "That name contains characters that are not allowed.";
  return null;
}

export function validateOtp(code: string): string | null {
  return /^\d{6}$/.test(code) ? null : "Enter the 6-digit code from the SMS.";
}

/** Only same-site relative paths may be used as post-login redirects (prevents open redirects). */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next) return null;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  if (/[\u0000-\u001f]/.test(next)) return null;
  return next;
}
