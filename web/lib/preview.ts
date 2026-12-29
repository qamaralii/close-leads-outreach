import { z } from "zod";
import { ccSchema, attachmentIdsSchema, MAX_ATTACHMENTS } from "./delivery";
import { escapeHtml, MAX_HTML_BODY_LENGTH, MAX_PLAIN_BODY_LENGTH, validateHtmlEmail } from "./html-email";

export const MERGE_VARIABLES = [
  { key: "first_name", label: "First name", sample: "Alex" },
  { key: "last_name", label: "Last name", sample: "Morgan" },
  { key: "full_name", label: "Full name", sample: "Alex Morgan" },
  { key: "company", label: "Company", sample: "Acme Corp" },
  { key: "title", label: "Title", sample: "VP Engineering" },
  { key: "industry", label: "Industry", sample: "Software" },
  { key: "referral_source", label: "Referral source", sample: "Stotio" },
  { key: "city", label: "City", sample: "Austin" },
  { key: "country", label: "Country", sample: "US" },
] as const;

export type MergeVariableKey = (typeof MERGE_VARIABLES)[number]["key"];

const MERGE_PATTERN =
  /(?<!\{)\{\{\s*(first_name|last_name|full_name|company|title|industry|referral_source|city|country)\s*\}\}(?!\})/g;

const baseRequestObject = z.object({
  requestId: z.uuid(),
  leadIds: z.array(z.string().regex(/^(?:lead_[A-Za-z0-9]+|ce_[a-f0-9]{32})$/)).min(1).max(1000),
  allowUnsubscribedIds: z.array(z.string().regex(/^(?:lead_[A-Za-z0-9]+|ce_[a-f0-9]{32})$/)).max(1000).default([]),
  sourceCampaignId: z.uuid().optional(),
  excludePriorSent: z.boolean().default(false),
  subject: z.string().min(1).max(998),
  body: z.string().min(1).max(MAX_HTML_BODY_LENGTH),
  isHtml: z.boolean().default(false),
  cc: ccSchema.default([]),
  attachmentIds: attachmentIdsSchema.default([]),
  inlineAttachmentIds: attachmentIdsSchema.default([]),
}).strict();

function refineRequest(
  data: { isHtml: boolean; body: string; attachmentIds: string[]; inlineAttachmentIds: string[] },
  ctx: z.RefinementCtx,
) {
  if (!data.isHtml && data.body.length > MAX_PLAIN_BODY_LENGTH) {
    ctx.addIssue({ code: "custom", path: ["body"], message: "Plain-text message exceeds 100,000 characters." });
  }
  if (!data.isHtml && data.inlineAttachmentIds.length > 0) {
    ctx.addIssue({ code: "custom", path: ["inlineAttachmentIds"], message: "Inline visuals require HTML mode." });
  }
  if (data.attachmentIds.length + data.inlineAttachmentIds.length > MAX_ATTACHMENTS) {
    ctx.addIssue({ code: "custom", path: ["attachmentIds"], message: "Combined attachments and inline visuals cannot exceed 20 files." });
  }
  const inlineSet = new Set(data.inlineAttachmentIds);
  if (data.attachmentIds.some(id => inlineSet.has(id))) {
    ctx.addIssue({ code: "custom", path: ["inlineAttachmentIds"], message: "A file cannot be both an attachment and an inline visual." });
  }
}

export const requestSchema = baseRequestObject.superRefine(refineRequest);

// Allows loading autosaved 0-recipient duplicate drafts into /campaigns/[id]/edit before contacts are selected.
export const draftRequestSchema = baseRequestObject
  .extend({
    leadIds: z.array(z.string().regex(/^(?:lead_[A-Za-z0-9]+|ce_[a-f0-9]{32})$/)).max(1000).default([]),
  })
  .strict()
  .superRefine(refineRequest);

export type Lead = {
  contact_key?: string | null;
  close_lead_id: string;
  close_contact_id?: string | null;
  company_name: string | null;
  contact_name: string | null;
  first_name: string | null;
  last_name?: string | null;
  contact_title?: string | null;
  email: string | null;
  is_unsubscribed?: boolean | null;
  industry?: string | null;
  referral_source?: string | null;
  city?: string | null;
  country?: string | null;
};

const GENERIC_EMAIL_PREFIXES = new Set([
  "info", "sales", "support", "admin", "administrator", "hello", "hi", "contact", "help", "team",
  "hr", "jobs", "careers", "billing", "accounts", "accounting", "finance", "marketing", "press",
  "media", "office", "mail", "email", "noreply", "no-reply", "donotreply", "do-not-reply",
  "notifications", "notification", "alerts", "alert", "automailer", "mailer", "newsletter", "news",
  "service", "services", "customerservice", "feedback", "enquiries", "enquiry", "inquiries",
  "inquiry", "legal", "privacy", "security", "compliance", "ops", "operations", "dev", "tech", "it",
  "webmaster", "postmaster", "founder", "founders", "ceo", "cto", "cfo", "partners", "partnerships",
  "investors", "investor", "relations", "events", "corporate", "corporatenetbanking", "netbanking",
  "banking", "customercare", "care", "desk", "helpdesk", "connect", "welcome", "onboarding",
  "growth", "success", "community", "general", "reception", "frontdesk", "orders", "order", "store",
  "shop", "subscribe", "unsubscribe", "reply", "auto", "bot", "system", "daemon", "root", "test", "demo",
  "usergroups", "procurement", "indirectprocurement",
]);

const GENERIC_EMAIL_TOKENS = new Set([
  "automailer", "noreply", "no-reply", "donotreply", "mailer", "notifications", "support", "billing",
]);

// Names like "dev" are generic only when standalone (e.g. dev@company.com), not when paired with a surname (dev.prakash@).
const STANDALONE_ONLY_GENERIC = new Set(["dev"]);

export function inferFirstNameFromEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return null;
  const local = trimmed.slice(0, at).split("+")[0] ?? "";
  const tokens = local.split(/[._-]+/).filter(Boolean);
  if (!tokens.length) return null;
  if (tokens.some(token => GENERIC_EMAIL_TOKENS.has(token.toLowerCase()))) return null;

  // Handle contractor/temp prefixes like "t-hema@mail.nasscom.in" -> "Hema".
  if (/^t-[A-Za-z]{2,25}\d*$/i.test(local) && tokens.length === 2) {
    const second = tokens[1].replace(/\d+$/, "");
    if (second.length >= 2 && second.length <= 25 && /^[A-Za-z]+$/.test(second) && !GENERIC_EMAIL_PREFIXES.has(second.toLowerCase())) {
      return second[0].toUpperCase() + second.slice(1).toLowerCase();
    }
  }

  // Handle dot-separated single-letter initials like "j.jethanandani@accenture.com" -> "J".
  const dotParts = local.split(".").filter(Boolean);
  if (
    dotParts.length >= 2 &&
    /^[A-Za-z]$/.test(dotParts[0]) &&
    dotParts.slice(1).some(part => /^[A-Za-z]{2,25}(?:-[A-Za-z]{2,25})?\d*$/.test(part))
  ) {
    return dotParts[0].toUpperCase();
  }

  const candidate = tokens[0].replace(/\d+$/, "");
  if (candidate.length < 2 || candidate.length > 25 || !/^[A-Za-z]+$/.test(candidate)) return null;
  const lower = candidate.toLowerCase();
  if (STANDALONE_ONLY_GENERIC.has(lower)) {
    if (tokens.length === 1) return null;
  } else if (GENERIC_EMAIL_PREFIXES.has(lower)) {
    return null;
  }
  return candidate[0].toUpperCase() + candidate.slice(1).toLowerCase();
}

const HONORIFIC_PREFIXES = new Set([
  "mr", "mrs", "ms", "miss", "mx", "dr", "prof", "professor", "sir", "madam",
  "capt", "captain", "col", "colonel", "maj", "major", "gen", "general",
  "lt", "rev", "hon", "shri", "smt", "eng", "engr",
]);

const NAME_SUFFIXES = new Set([
  "jr", "sr", "ii", "iii", "iv", "v", "phd", "md", "mba", "cpa", "pmp",
  "esq", "cfa", "cissp", "inc", "llc", "ltd", "gmbh", "corp", "pvt", "llp",
]);

const NON_PERSON_COMMA_PREFIXES = new Set([
  "office", "events", "event", "team", "department", "dept", "support",
  "admin", "info", "sales", "hr", "marketing", "operations", "ops",
  "helpdesk", "careers", "billing", "accounts", "communications",
]);

function stripEdgePunctuation(token: string): string {
  return token.replace(/^[,;:|/\\._"'`()\[\]<>\s-]+|[,;:|/\\"'`()\[\]<>\s-]+$/g, "").trim();
}

function cleanNameToken(raw: string): string {
  let cleaned = stripEdgePunctuation(raw).replace(/\.+$/g, "");
  // Strip trailing numeric disambiguators attached to alphabetic names (e.g. "Sharma1" -> "Sharma", "chauhan2" -> "chauhan").
  if (/^[A-Za-z\u00C0-\u024F]{2,}\d+$/.test(cleaned)) {
    cleaned = cleaned.replace(/\d+$/, "");
  }
  return cleaned.trim();
}

function normalizeWordCase(token: string): string {
  const letters = token.replace(/[^A-Za-z\u00C0-\u024F]/g, "");
  if (!letters) return token;
  const allUpper = letters.length > 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
  const allLower = letters.length >= 2 && letters === letters.toLowerCase() && letters !== letters.toUpperCase();
  if (!allUpper && !allLower) return token;
  return token
    .split("-")
    .map(part => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part))
    .join("-");
}

function isInitialToken(token: string): boolean {
  return /^(?:[A-Za-z]\.?|[A-Za-z]\.[A-Za-z]\.?)$/.test(token.trim());
}

function isHonorificToken(token: string): boolean {
  return HONORIFIC_PREFIXES.has(token.trim().toLowerCase().replace(/\.+$/g, ""));
}

function looksLikeSuffix(text: string): boolean {
  const tokens = text
    .trim()
    .split(/[\s,]+/)
    .map(t => t.toLowerCase().replace(/\.+$/g, ""))
    .filter(Boolean);
  return tokens.length > 0 && tokens.every(t => NAME_SUFFIXES.has(t));
}

function stripNameAnnotations(raw: string): string {
  let text = raw
    // Remove angle-bracketed emails: "Hijas Hassan <hijas@ctrl.qa>"
    .replace(/<[^>]*@[^>]*>/g, " ")
    // Remove standalone inline email tokens: "Daniel Medina dmedina@hortifrut.com (Head)"
    .replace(/\S+@\S+/g, " ")
    // Remove parenthetical or bracketed notes: "Joyce Lin (Fremont Christy St)"
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ");
  // Remove "/Department" or "/Team" suffixes while keeping the person's name before "/"
  if (text.includes("/")) {
    const beforeSlash = text.split("/")[0]?.trim() ?? "";
    if (beforeSlash) text = beforeSlash;
  }
  return text.replace(/[;|]+/g, " ").replace(/\s+/g, " ").trim();
}

function extractFirstFromTokens(rawTokens: string[]): { first: string | null; rest: string[] } {
  const tokens = rawTokens.map(t => t.trim()).filter(Boolean);
  while (tokens.length > 1 && isHonorificToken(tokens[0])) {
    tokens.shift();
  }
  if (!tokens.length) return { first: null, rest: [] };

  // Skip a leading single-letter initial when followed by a real given name + surname (e.g. "K. Radhika Yadav" -> "Radhika").
  if (
    tokens.length >= 3 &&
    isInitialToken(tokens[0]) &&
    cleanNameToken(tokens[1]).replace(/[^A-Za-z\u00C0-\u024F]/g, "").length >= 2
  ) {
    const given = normalizeWordCase(cleanNameToken(tokens[1]));
    if (given) return { first: given, rest: tokens.slice(2) };
  }

  const first = normalizeWordCase(cleanNameToken(tokens[0]));
  return { first: first || null, rest: tokens.slice(1) };
}

export type ParsedContactName = {
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  inferredFromEmail: boolean;
};

function needsFirstNameRepair(rawFirst: string, rawFull: string): boolean {
  if (!rawFirst) return true;
  if (rawFull.includes(",")) return true;
  if (rawFull.includes(" - ")) return true;
  if (/[,@/|()\[\]]/.test(rawFirst)) return true;
  if (/[._]/.test(rawFirst)) return true;
  if (/\d/.test(rawFirst)) return true;
  if (isHonorificToken(rawFirst) || isInitialToken(rawFirst)) return true;
  const letters = rawFirst.replace(/[^A-Za-z\u00C0-\u024F]/g, "");
  if (letters.length > 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase()) return true;
  if (letters.length >= 2 && letters === letters.toLowerCase() && letters !== letters.toUpperCase()) return true;
  return false;
}

export function parseContactName(
  lead: Pick<Lead, "contact_name" | "first_name" | "last_name" | "email">,
): ParsedContactName {
  const rawFull = lead.contact_name?.trim() ?? "";
  const rawFirst = lead.first_name?.trim() ?? "";
  const rawLast = lead.last_name?.trim() ?? "";
  const fallbackEmail =
    lead.email?.trim() ||
    (rawFull.includes("@") ? rawFull : "") ||
    (rawFirst.includes("@") ? rawFirst : "");

  // Respect clean, explicitly supplied first_name when neither contact_name nor first_name shows Close splitting issues.
  if (rawFirst && !needsFirstNameRepair(rawFirst, rawFull)) {
    const cleanLast =
      rawLast && !rawLast.includes("@") && !/[,@/|]/.test(rawLast)
        ? normalizeWordCase(cleanNameToken(rawLast))
        : null;
    const cleanFull = rawFull && !rawFull.includes("@") ? rawFull : [rawFirst, cleanLast].filter(Boolean).join(" ");
    return {
      firstName: rawFirst,
      lastName: cleanLast || null,
      fullName: cleanFull || rawFirst,
      inferredFromEmail: false,
    };
  }

  // 1. Parse contact_name when it's not merely an email address.
  if (rawFull) {
    const cleanedFull = stripNameAnnotations(rawFull);
    if (cleanedFull) {
      // Handle single dotted/underscored usernames stored as contact_name (e.g. "manoj.kumar .", "ritik.chauhan2").
      const compactFull = cleanedFull.replace(/\s+\.+$/, "").trim();
      if (!compactFull.includes(" ") && !compactFull.includes(",") && /[._]/.test(compactFull)) {
        const parts = compactFull
          .split(/[._]+/)
          .map(p => normalizeWordCase(cleanNameToken(p)))
          .filter(p => /^[A-Za-z\u00C0-\u024F]{2,}$/.test(p));
        if (parts.length >= 1) {
          const first = parts[0];
          const last = parts.length >= 2 ? parts.slice(1).join(" ") : null;
          return {
            firstName: first,
            lastName: last,
            fullName: last ? `${first} ${last}` : first,
            inferredFromEmail: false,
          };
        }
      }

      // Handle "Last, First [Middle]" format from Outlook/Exchange/Close (e.g. "K, Preetham", "Haque, Syed", "Kapasi, Jay N.").
      if (cleanedFull.includes(",")) {
        const commaIdx = cleanedFull.indexOf(",");
        const leftRaw = cleanedFull.slice(0, commaIdx).trim();
        const rightRaw = cleanedFull.slice(commaIdx + 1).replace(/,/g, " ").trim();
        const leftTokens = leftRaw.split(/\s+/).filter(Boolean);
        const firstLeftWord = (leftTokens[0] ?? "").toLowerCase().replace(/[^a-z]/g, "");
        const isLastCommaFirst =
          leftTokens.length >= 1 &&
          leftTokens.length <= 3 &&
          Boolean(rightRaw) &&
          !NON_PERSON_COMMA_PREFIXES.has(firstLeftWord) &&
          !looksLikeSuffix(rightRaw);

        if (isLastCommaFirst) {
          const rightTokens = rightRaw.split(/\s+/).filter(Boolean);
          const { first } = extractFirstFromTokens(rightTokens);
          const cleanedRight = rightTokens
            .filter(t => !isHonorificToken(t))
            .map(t => (isInitialToken(t) ? t.toUpperCase() : normalizeWordCase(cleanNameToken(t))))
            .filter(Boolean)
            .join(" ");
          const cleanedLeft = leftTokens
            .map(t => (isInitialToken(t) ? t.toUpperCase() : normalizeWordCase(cleanNameToken(t))))
            .filter(Boolean)
            .join(" ");
          if (first) {
            return {
              firstName: first,
              lastName: cleanedLeft || null,
              fullName: [cleanedRight || first, cleanedLeft].filter(Boolean).join(" ") || first,
              inferredFromEmail: false,
            };
          }
        }
      }

      // Handle "Company - Person" pattern (e.g. "PYLON - Suyash") when left side is ALL CAPS and right side is a single person name.
      if (cleanedFull.includes(" - ")) {
        const [leftPart, rightPart] = cleanedFull.split(/\s+-\s+/, 2);
        const leftLetters = (leftPart ?? "").replace(/[^A-Za-z]/g, "");
        const rightTokens = (rightPart ?? "").trim().split(/\s+/).filter(Boolean);
        if (
          leftLetters.length >= 2 &&
          leftLetters === leftLetters.toUpperCase() &&
          rightTokens.length >= 1 &&
          rightTokens.length <= 2 &&
          !/office|team|dept/i.test(rightPart ?? "")
        ) {
          const { first, rest } = extractFirstFromTokens(rightTokens);
          if (first) {
            const last = rest.map(t => normalizeWordCase(cleanNameToken(t))).filter(Boolean).join(" ") || null;
            return {
              firstName: first,
              lastName: last,
              fullName: last ? `${first} ${last}` : first,
              inferredFromEmail: false,
            };
          }
        }
      }

      // Standard "First [Middle] Last" format.
      const tokens = cleanedFull
        .replace(/,/g, " ")
        .split(/\s+/)
        .map(t => t.trim())
        .filter(t => t && t !== "-" && t !== ".");
      // Remove trailing credential suffixes like "Jr.", "PhD" from tokens before splitting.
      while (tokens.length > 1 && looksLikeSuffix(tokens[tokens.length - 1])) {
        tokens.pop();
      }
      const { first, rest } = extractFirstFromTokens(tokens);
      const cleanedRest = rest
        .map(t => (isInitialToken(t) ? t.toUpperCase() : normalizeWordCase(cleanNameToken(t))))
        .filter(Boolean);
      const last = cleanedRest.length ? cleanedRest[cleanedRest.length - 1] : null;
      const fullName = [first, ...cleanedRest].filter(Boolean).join(" ") || null;
      if (first && !isHonorificToken(first)) {
        return {
          firstName: first,
          lastName: last,
          fullName,
          inferredFromEmail: false,
        };
      }
    }
  }

  // 2. Fallback to cleaned direct first_name / last_name columns (when contact_name was absent or empty).
  if (rawFirst && !rawFirst.includes("@")) {
    const cleanedFirst = normalizeWordCase(cleanNameToken(stripNameAnnotations(rawFirst)));
    const cleanedLast =
      rawLast && !rawLast.includes("@")
        ? normalizeWordCase(cleanNameToken(stripNameAnnotations(rawLast)))
        : null;
    if (cleanedFirst && !isHonorificToken(cleanedFirst)) {
      return {
        firstName: cleanedFirst,
        lastName: cleanedLast || null,
        fullName: [cleanedFirst, cleanedLast].filter(Boolean).join(" "),
        inferredFromEmail: false,
      };
    }
  }

  // 3. Final fallback: safe email-derived first name (rejecting generic/role/automailer addresses).
  const inferred = inferFirstNameFromEmail(fallbackEmail);
  return {
    firstName: inferred,
    lastName: null,
    fullName: inferred,
    inferredFromEmail: Boolean(inferred),
  };
}

export function resolveFirstName(lead: Pick<Lead, "first_name" | "contact_name" | "email">): string | null {
  return parseContactName(lead).firstName;
}

export function resolveLastName(lead: Pick<Lead, "last_name" | "contact_name">): string | null {
  const parsed = parseContactName({ ...lead, first_name: null, email: null });
  if (parsed.lastName) return parsed.lastName;
  const direct = lead.last_name?.trim();
  if (!direct || direct.includes("@")) return null;
  const cleaned = normalizeWordCase(cleanNameToken(stripNameAnnotations(direct)));
  return cleaned || null;
}

export function resolveFullName(lead: Pick<Lead, "contact_name" | "first_name" | "last_name" | "email">): string | null {
  return parseContactName(lead).fullName;
}

function resolveMergeField(lead: Lead, key: MergeVariableKey): string | null | undefined {
  switch (key) {
    case "first_name": return resolveFirstName(lead);
    case "last_name": return resolveLastName(lead);
    case "full_name": return resolveFullName(lead);
    case "company": return lead.company_name;
    case "title": return lead.contact_title;
    case "industry": return lead.industry;
    case "referral_source": return lead.referral_source;
    case "city": return lead.city;
    case "country": return lead.country;
  }
}

export function validEmail(value: string | null): value is string {
  if (!value) return false;
  const email = value.trim();
  if (email.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+$/.test(email)) return false;
  const [local, domain] = email.split("@");
  return local.length <= 64 && !local.startsWith(".") && !local.endsWith(".") && !local.includes("..") && domain.includes(".") && domain.split(".").every(p => p.length > 0 && p.length <= 63 && !p.startsWith("-") && !p.endsWith("-"));
}

function checkText(text: string, subject: boolean) {
  if (!text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) || (subject && /[\r\n\t]/.test(text))) throw Error("Invalid message text or subject line breaks.");
}

function hasInvalidPlaceholders(text: string, isHtml: boolean) {
  if (!isHtml) return /\{\{|\}\}/.test(text);
  // Allow nested CSS closing braces (e.g. `@media{ .a{...}}`) inside <style> blocks.
  const withoutStyle = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, block => (/\{\{/.test(block) ? "{{" : ""));
  return /\{\{|\}\}/.test(withoutStyle);
}

export function validateMessage(subject: string, body: string, isHtml = false, allowedInlineIds: string[] = []) {
  checkText(subject, true);
  if (isHtml) validateHtmlEmail(body, allowedInlineIds);
  else checkText(body, false);
  const maxBody = isHtml ? MAX_HTML_BODY_LENGTH : MAX_PLAIN_BODY_LENGTH;
  if (subject.length > 998 || body.length > maxBody || /\{\{|\}\}/.test(subject) || hasInvalidPlaceholders(body, isHtml)) {
    throw Error("Use filled-in text for individual messages, with no template placeholders.");
  }
}

export function resolvePreview(
  input: Pick<z.infer<typeof requestSchema>, "leadIds" | "subject" | "body" | "requestId"> & {
    isHtml?: boolean;
    inlineAttachmentIds?: string[];
    allowUnsubscribedIds?: string[];
    excludePriorSent?: boolean;
  },
  leads: Lead[],
  suppressions: Set<string>,
  priorSentEmails: Set<string> = new Set(),
  customizedByEmail?: Map<string, { rendered_subject: string; rendered_body: string }>,
) {
  const isHtml = Boolean(input.isHtml);
  const inlineAttachmentIds = input.inlineAttachmentIds ?? [];
  const allowUnsubscribed = new Set(input.allowUnsubscribedIds ?? []);
  const excludePriorSent = Boolean(input.excludePriorSent);
  checkText(input.subject, true);
  if (isHtml) validateHtmlEmail(input.body, inlineAttachmentIds);
  else checkText(input.body, false);
  if (/\{\{|\}\}/.test(input.subject.replace(MERGE_PATTERN, "")) || hasInvalidPlaceholders(input.body.replace(MERGE_PATTERN, ""), isHtml)) {
    throw Error(
      `Supported placeholders: ${MERGE_VARIABLES.map(v => `{{${v.key}}}`).join(", ")}.`,
    );
  }
  if (new Set(input.leadIds).size !== input.leadIds.length) throw Error("Duplicate lead selection.");
  const seen = new Set<string>();
  const recipients = [];
  const excluded: { close_lead_id: string; reason: string }[] = [];
  for (const id of input.leadIds) {
    const lead = leads.find(row =>
      (row.contact_key && row.contact_key === id) ||
      (!row.contact_key && row.close_lead_id === id) ||
      (id.startsWith("lead_") && row.close_lead_id === id),
    );
    const email = lead?.email?.trim() ?? null;
    const unsubscribedBlocked = Boolean(
      lead?.is_unsubscribed &&
        !allowUnsubscribed.has(id) &&
        !(lead.contact_key && allowUnsubscribed.has(lead.contact_key)) &&
        !allowUnsubscribed.has(lead.close_lead_id),
    );
    const reason = !lead
      ? "lead_not_found"
      : !validEmail(email)
        ? "missing_or_invalid_email"
        : suppressions.has(email.toLowerCase())
          ? "suppressed"
          : excludePriorSent && priorSentEmails.has(email.toLowerCase())
            ? "already_sent_in_source"
            : unsubscribedBlocked
              ? "close_unsubscribed"
              : seen.has(email.toLowerCase())
                ? "duplicate_email"
                : null;
    if (reason) { excluded.push({ close_lead_id: lead?.close_lead_id ?? id, reason }); continue; }
    seen.add(email!.toLowerCase());
    const customFallback = customizedByEmail?.get(email!.toLowerCase());
    function render(text: string, subject: boolean) {
      let missingPlaceholder = false;
      const result = text.replace(MERGE_PATTERN, (_, key: MergeVariableKey) => {
        const value = resolveMergeField(lead!, key);
        if (!value?.trim()) {
          if (customFallback) {
            missingPlaceholder = true;
            return "";
          }
          throw Error(`Missing ${key} for ${lead!.contact_name || email || id}. Edit your selection or template.`);
        }
        const trimmed = value.trim();
        return !subject && isHtml ? escapeHtml(trimmed) : trimmed;
      });
      if (missingPlaceholder && customFallback) {
        return subject ? customFallback.rendered_subject : customFallback.rendered_body;
      }
      if (subject) checkText(result, true);
      else if (isHtml) validateHtmlEmail(result, inlineAttachmentIds);
      else checkText(result, false);
      const maxLen = subject ? 998 : isHtml ? MAX_HTML_BODY_LENGTH : MAX_PLAIN_BODY_LENGTH;
      if ((subject ? /\{\{|\}\}/.test(result) : hasInvalidPlaceholders(result, isHtml)) || result.length > maxLen) {
        throw Error(`Invalid personalized message for ${lead!.contact_name || email || id}.`);
      }
      return result;
    }
    recipients.push({
      close_lead_id: lead!.close_lead_id,
      close_contact_id: lead!.close_contact_id ?? null,
      contact_key: lead!.contact_key ?? null,
      recipient_email: email!,
      recipient_name: lead!.contact_name,
      company_name: lead!.company_name,
      rendered_subject: render(input.subject, true),
      rendered_body: render(input.body, false),
    });
  }
  if (!recipients.length) throw Error("No eligible recipients. Check email addresses, selection, and suppressions.");
  return { recipients, excluded };
}
