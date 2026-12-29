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

export const requestSchema = z.object({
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
}).strict().superRefine((data, ctx) => {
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
});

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
]);

const GENERIC_EMAIL_TOKENS = new Set([
  "automailer", "noreply", "no-reply", "donotreply", "mailer", "notifications", "support", "billing",
]);

export function inferFirstNameFromEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return null;
  const local = trimmed.slice(0, at).split("+")[0] ?? "";
  const tokens = local.split(/[._-]+/).filter(Boolean);
  if (!tokens.length) return null;
  const candidate = tokens[0].replace(/\d+$/, "");
  if (candidate.length < 2 || candidate.length > 25 || !/^[A-Za-z]+$/.test(candidate)) return null;
  const lower = candidate.toLowerCase();
  if (GENERIC_EMAIL_PREFIXES.has(lower)) return null;
  if (tokens.some(token => GENERIC_EMAIL_TOKENS.has(token.toLowerCase()))) return null;
  return candidate[0].toUpperCase() + candidate.slice(1).toLowerCase();
}

export function resolveFirstName(lead: Pick<Lead, "first_name" | "contact_name" | "email">): string | null {
  const direct = lead.first_name?.trim();
  if (direct) return direct;
  const fromContactName = lead.contact_name?.trim().split(/\s+/)[0];
  if (fromContactName) return fromContactName;
  return inferFirstNameFromEmail(lead.email);
}

export function resolveLastName(lead: Pick<Lead, "last_name" | "contact_name">): string | null {
  const direct = lead.last_name?.trim();
  if (direct) return direct;
  const full = lead.contact_name?.trim();
  if (!full) return null;
  const parts = full.split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(" ") : null;
}

export function resolveFullName(lead: Pick<Lead, "contact_name" | "first_name" | "last_name" | "email">): string | null {
  const full = lead.contact_name?.trim();
  if (full) return full;
  const combined = [lead.first_name?.trim(), lead.last_name?.trim()].filter(Boolean).join(" ");
  if (combined) return combined;
  return resolveFirstName(lead);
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
    function render(text: string, subject: boolean) {
      const result = text.replace(MERGE_PATTERN, (_, key: MergeVariableKey) => {
        const value = resolveMergeField(lead!, key);
        if (!value?.trim()) throw Error(`Missing ${key} for ${lead!.contact_name || email || id}. Edit your selection or template.`);
        const trimmed = value.trim();
        return !subject && isHtml ? escapeHtml(trimmed) : trimmed;
      });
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
