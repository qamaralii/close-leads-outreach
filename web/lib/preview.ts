import { z } from "zod";
import { ccSchema, attachmentIdsSchema, MAX_ATTACHMENTS } from "./delivery";
import { escapeHtml, MAX_HTML_BODY_LENGTH, MAX_PLAIN_BODY_LENGTH, validateHtmlEmail } from "./html-email";

export const requestSchema = z.object({
  requestId: z.uuid(),
  leadIds: z.array(z.string().regex(/^(?:lead_[A-Za-z0-9]+|ce_[a-f0-9]{32})$/)).min(1).max(1000),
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
  email: string | null;
};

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
  input: Pick<z.infer<typeof requestSchema>, "leadIds" | "subject" | "body" | "requestId"> & { isHtml?: boolean; inlineAttachmentIds?: string[] },
  leads: Lead[],
  suppressions: Set<string>,
) {
  const isHtml = Boolean(input.isHtml);
  const inlineAttachmentIds = input.inlineAttachmentIds ?? [];
  checkText(input.subject, true);
  if (isHtml) validateHtmlEmail(input.body, inlineAttachmentIds);
  else checkText(input.body, false);
  const pattern = /(?<!\{)\{\{\s*(first_name|company)\s*\}\}(?!\})/g;
  if (/\{\{|\}\}/.test(input.subject.replace(pattern, "")) || hasInvalidPlaceholders(input.body.replace(pattern, ""), isHtml)) {
    throw Error("Supported placeholders: {{first_name}} and {{company}}.");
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
    const reason = !lead ? "lead_not_found" : !validEmail(email) ? "missing_or_invalid_email" : suppressions.has(email.toLowerCase()) ? "suppressed" : seen.has(email.toLowerCase()) ? "duplicate_email" : null;
    if (reason) { excluded.push({ close_lead_id: lead?.close_lead_id ?? id, reason }); continue; }
    seen.add(email!.toLowerCase());
    function render(text: string, subject: boolean) {
      const result = text.replace(pattern, (_, key) => {
        const value = key === "first_name" ? lead!.first_name : lead!.company_name;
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
