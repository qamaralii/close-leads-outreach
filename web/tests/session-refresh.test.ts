import { test } from "node:test";
import assert from "node:assert/strict";
import { needsSessionRefresh } from "../lib/session-refresh";

function encodeBase64Url(value: string) {
  return Buffer.from(value, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function makeJwt(exp: number) {
  return `${encodeBase64Url(JSON.stringify({ alg: "HS256" }))}.${encodeBase64Url(JSON.stringify({ exp }))}.sig`;
}

test("needsSessionRefresh skips refresh when no auth cookie or fresh session, and refreshes near expiry or on malformed cookies", () => {
  const now = 1_700_000_000;
  assert.equal(needsSessionRefresh([], now), false);
  assert.equal(needsSessionRefresh([{ name: "unrelated", value: "abc" }], now), false);

  // Fresh base64-prefixed chunked @supabase/ssr cookie (> 5 min remaining)
  const freshPayload = "base64-" + encodeBase64Url(JSON.stringify({ access_token: makeJwt(now + 1800), expires_at: now + 1800 }));
  assert.equal(
    needsSessionRefresh(
      [
        { name: "sb-proj-auth-token.1", value: freshPayload.slice(20) },
        { name: "sb-proj-auth-token.0", value: freshPayload.slice(0, 20) },
      ],
      now,
    ),
    false,
  );

  // Expiring soon (within 5-minute window) triggers refresh
  const expiringPayload = "base64-" + encodeBase64Url(JSON.stringify({ access_token: makeJwt(now + 120), expires_at: now + 120 }));
  assert.equal(needsSessionRefresh([{ name: "sb-proj-auth-token", value: expiringPayload }], now), true);

  // Legacy array cookie without expires_at falls back to JWT exp
  assert.equal(needsSessionRefresh([{ name: "sb-proj-auth-token", value: JSON.stringify([makeJwt(now + 900)]) }], now), false);
  assert.equal(needsSessionRefresh([{ name: "sb-proj-auth-token", value: JSON.stringify([makeJwt(now + 60)]) }], now), true);

  // Malformed cookie fails safe to refreshing
  assert.equal(needsSessionRefresh([{ name: "sb-proj-auth-token", value: "not-valid-json" }], now), true);
});
