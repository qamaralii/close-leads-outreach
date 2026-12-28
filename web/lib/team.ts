import { z } from "zod";

export const memberRoleSchema = z.enum(["admin", "member"]);
export type TeamRole = z.infer<typeof memberRoleSchema>;

export const inviteMemberSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email("Enter a valid work email address.")
      .max(254)
      .transform(v => v.toLowerCase()),
    role: memberRoleSchema.default("member"),
    password: z
      .string()
      .min(12, "Use a password of at least 12 characters.")
      .max(128, "Password cannot exceed 128 characters."),
  })
  .strict();

export const updateAccessSchema = z
  .object({
    userId: z.uuid(),
    role: memberRoleSchema,
    isActive: z.boolean(),
  })
  .strict();

export const resetPasswordSchema = z
  .object({
    userId: z.uuid(),
    password: z
      .string()
      .min(12, "Use a password of at least 12 characters.")
      .max(128, "Password cannot exceed 128 characters."),
  })
  .strict();

const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const LOWER = "abcdefghijkmnopqrstuvwxyz";
const DIGITS = "23456789";
const SYMBOLS = "!@#$%&*-_";
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

function randomIndex(max: number): number {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0]! % max;
}

export function generateStrongPassword(length = 16): string {
  const target = Math.max(12, Math.min(64, length));
  const chars = [
    UPPER[randomIndex(UPPER.length)]!,
    LOWER[randomIndex(LOWER.length)]!,
    DIGITS[randomIndex(DIGITS.length)]!,
    SYMBOLS[randomIndex(SYMBOLS.length)]!,
  ];
  while (chars.length < target) {
    chars.push(ALL[randomIndex(ALL.length)]!);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    [chars[i], chars[j]] = [chars[j]!, chars[i]!];
  }
  return chars.join("");
}

export function formatCredentialsText(input: { appUrl: string; email: string; password: string }) {
  const loginUrl = input.appUrl.replace(/\/+$/, "") + "/login";
  return [
    "Intugle Outreach login details:",
    `URL: ${loginUrl}`,
    `Email: ${input.email}`,
    `Temporary password: ${input.password}`,
  ].join("\n");
}
