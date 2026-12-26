// The emailed-link token types /auth/confirm will verify. These are the three a login email uses: "email" (the
// current name for a sign-in or sign-up link), "magiclink" (the older name) and "signup". Recovery, invite and
// email-change tokens are refused: a login page must never be a way to run those.
export const LOGIN_OTP_TYPES = ["email", "magiclink", "signup"] as const;
export type LoginOtpType = (typeof LOGIN_OTP_TYPES)[number];

export function loginOtpType(value: unknown): LoginOtpType | null {
  return typeof value === "string" && (LOGIN_OTP_TYPES as readonly string[]).includes(value) ? (value as LoginOtpType) : null;
}

/** A token hash as Supabase sends it: one run of letters, digits, dashes and underscores, not absurdly long. */
export function loginTokenHash(value: unknown): string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,200}$/.test(value) ? value : "";
}

/** The code typed from an email: 6 to 10 digits. Spaces and dashes people add when copying are ignored. */
export function loginCode(value: unknown): string {
  const digits = typeof value === "string" ? value.replace(/[\s-]/g, "") : "";
  return /^\d{6,10}$/.test(digits) ? digits : "";
}
