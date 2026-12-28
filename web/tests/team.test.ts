import { test } from "node:test";
import assert from "node:assert/strict";
import { formatCredentialsText, generateStrongPassword, inviteMemberSchema } from "../lib/team";

test("generateStrongPassword produces 16-char passwords with all character classes and no ambiguous glyphs", () => {
  for (let i = 0; i < 15; i++) {
    const pwd = generateStrongPassword(16);
    assert.equal(pwd.length, 16);
    assert.match(pwd, /[A-Z]/);
    assert.match(pwd, /[a-z]/);
    assert.match(pwd, /[0-9]/);
    assert.match(pwd, /[!@#$%&*\-_]/);
    assert.doesNotMatch(pwd, /[Il1O0]/);
  }
});

test("inviteMemberSchema normalizes email, defaults role, and rejects weak passwords or extra keys", () => {
  const ok = inviteMemberSchema.safeParse({
    email: "  Alex@Intugle.AI ",
    password: "StrongPassword!23",
  });
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.email, "alex@intugle.ai");
    assert.equal(ok.data.role, "member");
  }
  assert.equal(inviteMemberSchema.safeParse({ email: "alex@intugle.ai", password: "short" }).success, false);
  assert.equal(inviteMemberSchema.safeParse({ email: "not-an-email", password: "StrongPassword!23" }).success, false);
  assert.equal(inviteMemberSchema.safeParse({ email: "a@b.com", password: "StrongPassword!23", role: "superadmin" }).success, false);
  assert.equal(inviteMemberSchema.safeParse({ email: "a@b.com", password: "StrongPassword!23", extra: true }).success, false);
});

test("formatCredentialsText produces clean shareable login details", () => {
  const text = formatCredentialsText({
    appUrl: "https://intugle-leads.up.railway.app/",
    email: "alex@intugle.ai",
    password: "StrongPassword!23",
  });
  assert.match(text, /URL: https:\/\/intugle-leads\.up\.railway\.app\/login/);
  assert.match(text, /Email: alex@intugle\.ai/);
  assert.match(text, /Temporary password: StrongPassword!23/);
});
