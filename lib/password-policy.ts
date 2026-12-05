export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON_WEAK_PASSWORDS = new Set([
  "password",
  "password1",
  "password123",
  "12345678",
  "123456789",
  "1234567890",
  "qwerty123",
  "letmein123",
  "welcome1",
  "biolio123",
  "changeme1",
  "admin123",
]);

export type PasswordStrength = "weak" | "fair" | "strong";

export interface PasswordValidationResult {
  valid: boolean;
  strength: PasswordStrength;
  message: string | null;
  errors: string[];
  checks: {
    minLength: boolean;
    maxLength: boolean;
    hasLetter: boolean;
    hasNumber: boolean;
    notTrivial: boolean;
    notSameAsCurrent: boolean;
  };
}

export function validatePasswordPolicy(
  password: string,
  options?: { email?: string | null; currentPassword?: string | null }
): PasswordValidationResult {
  const value = typeof password === "string" ? password : "";
  const trimmed = value.trim();
  const minLength = value.length >= PASSWORD_MIN_LENGTH;
  const maxLength = value.length <= PASSWORD_MAX_LENGTH;
  const hasLetter = /[A-Za-z]/.test(value);
  const hasNumber = /[0-9]/.test(value);

  const lower = trimmed.toLowerCase();
  const emailLower = (options?.email || "").trim().toLowerCase();
  const emailLocal = emailLower.includes("@") ? emailLower.split("@", 1)[0] : "";
  const matchesEmail = Boolean(
    emailLower &&
      (lower === emailLower || (emailLocal.length >= 4 && lower === emailLocal))
  );
  const notTrivial =
    trimmed.length > 0 &&
    !COMMON_WEAK_PASSWORDS.has(lower) &&
    !matchesEmail &&
    new Set(value).size >= 3;

  const notSameAsCurrent =
    typeof options?.currentPassword !== "string" ||
    options.currentPassword.length === 0 ||
    value !== options.currentPassword;

  const errors: string[] = [];
  if (!minLength) {
    errors.push(`Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`);
  }
  if (!maxLength) {
    errors.push(`Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.`);
  }
  if (!hasLetter || !hasNumber) {
    errors.push("Include at least one letter and one number.");
  }
  if (!notTrivial) {
    errors.push("Choose a less predictable password that does not match your email.");
  }
  if (!notSameAsCurrent) {
    errors.push("New password must differ from your current password.");
  }

  let strength: PasswordStrength = "weak";
  if (minLength && maxLength && hasLetter && hasNumber && notTrivial) {
    const hasSymbolOrMixedCase =
      (/[^A-Za-z0-9]/.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value))) &&
      value.length >= 12;
    strength = hasSymbolOrMixedCase ? "strong" : "fair";
  }

  return {
    valid: errors.length === 0,
    strength,
    message: errors[0] || null,
    errors,
    checks: {
      minLength,
      maxLength,
      hasLetter,
      hasNumber,
      notTrivial,
      notSameAsCurrent,
    },
  };
}
