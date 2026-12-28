const AUTH_COOKIE_PATTERN = /^sb-[a-z0-9-]+-auth-token(?:\.(\d+))?$/i;
const REFRESH_WINDOW_SECONDS = 300;

function decodeBase64Url(input: string) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}

function readJwtExp(token: unknown): number | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(decodeBase64Url(parts[1])) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : null;
  } catch {
    return null;
  }
}

function decodeCookiePayload(raw: string): unknown {
  const text = raw.startsWith("base64-") ? decodeBase64Url(raw.slice(7)) : raw;
  try {
    return JSON.parse(text);
  } catch {
    try {
      return JSON.parse(decodeURIComponent(text));
    } catch {
      return null;
    }
  }
}

/**
 * Checks locally whether the Supabase auth cookie needs a server-side refresh
 * in proxy.ts. This is ONLY a cookie-refresh hint; authorization is always
 * enforced by requireMember() via db.auth.getUser() + outreach_members.
 */
export function needsSessionRefresh(
  cookies: { name: string; value: string }[],
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const chunks: { index: number; value: string }[] = [];
  for (const cookie of cookies) {
    const match = AUTH_COOKIE_PATTERN.exec(cookie.name);
    if (!match) continue;
    chunks.push({ index: match[1] ? Number.parseInt(match[1], 10) : -1, value: cookie.value });
  }
  if (!chunks.length) return false;
  chunks.sort((a, b) => a.index - b.index);
  const raw = chunks.map(c => c.value).join("");
  const parsed = decodeCookiePayload(raw);
  if (!parsed || typeof parsed !== "object") return true;

  let expiresAt: number | null = null;
  if (Array.isArray(parsed)) {
    expiresAt = readJwtExp(parsed[0]);
  } else {
    const record = parsed as { expires_at?: unknown; access_token?: unknown };
    if (typeof record.expires_at === "number" && Number.isFinite(record.expires_at)) {
      expiresAt = record.expires_at;
    } else {
      expiresAt = readJwtExp(record.access_token);
    }
  }
  if (expiresAt === null) return true;
  return expiresAt - nowSeconds <= REFRESH_WINDOW_SECONDS;
}
