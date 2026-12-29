"use server";
import { requireMember } from "@/lib/auth";
import { adminClient } from "@/lib/supabase";
import { requestSchema, resolvePreview, validateMessage, type Lead } from "@/lib/preview";
import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { resolveSchedule } from "@/lib/scheduling";
import { ccSchema, attachmentIdsSchema } from "@/lib/delivery";
import { validateAttachments } from "@/lib/attachments";
import { extractReferencedInlineIds, MAX_HTML_BODY_LENGTH } from "@/lib/html-email";

export async function prepare(input: unknown): Promise<{ error?: string; campaignId?: string }> {
  const { user, db } = await requireMember();
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Invalid preview request. Select up to 1,000 contacts and check message length." };
  const request = parsed.data;
  // A replay returns the immutable saved preview before resolving changing contact data.
  const [existingRes, connectionRes] = await Promise.all([
    db.from("campaigns").select("id,app_request").eq("created_by", user.id).eq("request_id", request.requestId).maybeSingle(),
    db.from("outlook_connections").select("id,status,mailbox_email").eq("user_id", user.id).maybeSingle(),
  ]);
  if (existingRes.error) return { error: "Could not check existing previews. Retry with the same request." };
  if (existingRes.data) {
    const old = requestSchema.safeParse(existingRes.data.app_request);
    if (!old.success || JSON.stringify(old.data) !== JSON.stringify(request)) return { error: "Request ID conflicts with another preview. Start a new preview." };
    return { campaignId: existingRes.data.id };
  }
  if (connectionRes.error || connectionRes.data?.status !== "active") return { error: "Connect Outlook from the dashboard before creating a preview." };
  const resolved = await resolveRequest(request, db, user.id);
  if ("error" in resolved) return resolved;
  const { data: id, error } = await adminClient().rpc("prepare_app_preview", {
    p_user_id: user.id, p_request_id: request.requestId, p_sender_connection_id: connectionRes.data.id,
    p_subject_template: request.subject, p_body_template: request.body,
    p_recipients: resolved.recipients, p_app_request: request, p_exclusions: resolved.excluded,
  });
  if (error || typeof id !== "string") return { error: error?.message.includes("25 MB") ? "Combined attachments and inline visuals exceed 25 MB per email." : error?.message.includes("Inline visual") ? error.message : error?.message.includes("Source campaign unavailable") ? "Original campaign is no longer available." : "Preview save could not be confirmed. Retry unchanged input; the same request ID will be retained." };
  revalidatePath("/");
  return { campaignId: id };
}

export async function duplicateCampaign(sourceCampaignId: string): Promise<{ error?: string; campaignId?: string }> {
  const { user } = await requireMember();
  if (!z.uuid().safeParse(sourceCampaignId).success) return { error: "Invalid campaign ID." };
  const requestId = crypto.randomUUID();
  const { data: id, error } = await adminClient().rpc("duplicate_outreach_campaign", {
    p_user_id: user.id,
    p_source_campaign_id: sourceCampaignId,
    p_request_id: requestId,
  });
  if (error || typeof id !== "string") {
    if (error?.message.includes("Sender connection unavailable")) {
      return { error: "Connect Outlook from the dashboard before duplicating a campaign." };
    }
    if (error?.message.includes("Source campaign unavailable")) {
      return { error: "Campaign could not be found." };
    }
    return { error: "Could not duplicate campaign. Please try again." };
  }
  revalidatePath("/");
  return { campaignId: id };
}

export async function deleteDraft(campaignId: string): Promise<{ error?: string; ok?: boolean }> {
  const { user } = await requireMember();
  if (!z.uuid().safeParse(campaignId).success) return { error: "Invalid campaign ID." };
  const { error } = await adminClient().rpc("delete_outreach_draft", {
    p_user_id: user.id,
    p_campaign_id: campaignId,
  });
  if (error) {
    if (error.message.includes("Only draft campaigns")) {
      return { error: "Scheduled or submitted campaigns cannot be deleted." };
    }
    return { error: "Could not delete draft. Refresh and try again." };
  }
  revalidatePath("/");
  revalidatePath(`/campaigns/${campaignId}`);
  return { ok: true };
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += size) result.push(items.slice(start, start + size));
  return result;
}

async function resolveRequest(
  request: z.infer<typeof requestSchema>,
  db: Awaited<ReturnType<typeof requireMember>>["db"],
  userId: string,
  customizedByEmail?: Map<string, { rendered_subject: string; rendered_body: string }>,
) {
  const admin = adminClient();
  const contactKeyBatches = chunk(request.leadIds.filter(id => id.startsWith("ce_")), 200);
  const legacyLeadBatches = chunk(request.leadIds.filter(id => id.startsWith("lead_")), 200);

  let leads: Lead[];
  const priorSentEmails = new Set<string>();
  try {
    const [, contactResults, legacyResults, priorRows] = await Promise.all([
      validateAttachments(userId, request.attachmentIds, request.inlineAttachmentIds),
      Promise.all(
        contactKeyBatches.map(async batch => {
          const { data, error } = await db
            .from("close_contact_directory")
            .select(
              "contact_key,close_lead_id,close_contact_id,company_name,contact_name,first_name,last_name,contact_title,email,is_unsubscribed,industry,referral_source,city,country",
            )
            .in("contact_key", batch)
            .order("contact_key")
            .range(0, batch.length - 1);
          if (error) throw Error("Contact lookup failed.");
          return data as Lead[];
        }),
      ),
      Promise.all(
        legacyLeadBatches.map(async batch => {
          const { data, error } = await db
            .from("close_leads")
            .select(
              "close_lead_id,company_name,contact_name,first_name,last_name,contact_title,email,industry,referral_source,city,country",
            )
            .in("close_lead_id", batch)
            .order("close_lead_id")
            .range(0, batch.length - 1);
          if (error) throw Error("Contact lookup failed.");
          return data as Lead[];
        }),
      ),
      request.sourceCampaignId && request.excludePriorSent
        ? db.rpc("get_campaign_lineage_prior_emails", { p_source_campaign_id: request.sourceCampaignId }).then(res => {
            if (res.error) throw Error("Could not check prior campaign recipients.");
            return (res.data ?? []) as { normalized_email: string }[];
          })
        : Promise.resolve([] as { normalized_email: string }[]),
    ]);
    leads = [...contactResults.flat(), ...legacyResults.flat()];
    for (const row of priorRows) {
      if (row.normalized_email) priorSentEmails.add(row.normalized_email.toLowerCase());
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Contact lookup failed." };
  }

  const emails = [...new Set([...leads.map(l => l.email?.trim().toLowerCase()).filter((s): s is string => !!s), ...request.cc])];
  const suppressed = new Set<string>();
  try {
    const suppressionResults = await Promise.all(
      chunk(emails, 200).map(async batch => {
        const { data, error } = await admin
          .from("email_suppressions")
          .select("normalized_email")
          .in("normalized_email", batch)
          .order("normalized_email")
          .range(0, batch.length - 1);
        if (error) throw Error("Suppression check failed.");
        return data;
      }),
    );
    for (const rows of suppressionResults) rows.forEach(r => suppressed.add(r.normalized_email));
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Suppression check failed." };
  }

  let resolved;
  if (request.cc.some(address => suppressed.has(address))) return { error: "A CC address is suppressed. Remove it before creating a preview." };
  try { resolved = resolvePreview(request, leads, suppressed, priorSentEmails, customizedByEmail); }
  catch (error) { return { error: error instanceof Error ? error.message : "Preview resolution failed." }; }
  return resolved;
}

const editSchema = z.object({ campaignId: z.uuid(), revision: z.number().int().positive(), editId: z.uuid() }).strict();
const messageSchema = editSchema.extend({ recipientId: z.uuid(), reset: z.boolean(), subject: z.string().max(998), body: z.string().max(MAX_HTML_BODY_LENGTH) });

export async function editCampaign(input: unknown, previewInput: unknown): Promise<{ error?: string; campaignId?: string }> {
  const { user, db } = await requireMember();
  const parsed = editSchema.safeParse(input), request = requestSchema.safeParse(previewInput);
  if (!parsed.success || !request.success) return { error: (!request.success && request.error.issues[0]?.message) || "Invalid draft changes. Check your selection and message." };
  const { data: campaign } = await db.from("campaigns").select("request_id,status,revision,last_edit,is_html").eq("id", parsed.data.campaignId).eq("created_by", user.id).single();
  if (!campaign || campaign.status !== "draft") return { error: "This campaign is no longer an editable draft." };
  request.data.requestId = campaign.request_id;
  if (campaign.last_edit?.editId === parsed.data.editId) {
    const previous = requestSchema.safeParse(campaign.last_edit.request);
    if (previous.success && JSON.stringify(previous.data) === JSON.stringify(request.data)) return { campaignId: parsed.data.campaignId };
    return { error: "Edit ID conflict. Refresh before saving." };
  }
  if (campaign.revision !== parsed.data.revision) return { error: "This draft changed in another tab. Refresh before editing." };
  const sameFormat = Boolean(campaign.is_html) === Boolean(request.data.isHtml);
  const customRowsRes = sameFormat
    ? await db
        .from("campaign_recipients")
        .select("close_lead_id,recipient_email,rendered_subject,rendered_body")
        .eq("campaign_id", parsed.data.campaignId)
        .eq("customized", true)
    : { data: null };
  const customizedByEmail = new Map<string, { rendered_subject: string; rendered_body: string }>();
  for (const row of customRowsRes.data ?? []) {
    customizedByEmail.set(row.recipient_email.trim().toLowerCase(), {
      rendered_subject: row.rendered_subject,
      rendered_body: row.rendered_body,
    });
  }
  const resolved = await resolveRequest(request.data, db, user.id, customizedByEmail);
  if ("error" in resolved) return resolved;
  if (campaign.is_html && request.data.isHtml) {
    const retained = new Set(resolved.recipients.map(r => `${r.close_lead_id}:${r.recipient_email.trim().toLowerCase()}`));
    const allowedInline = new Set(request.data.inlineAttachmentIds.map(id => id.toLowerCase()));
    for (const row of customRowsRes.data ?? []) {
      if (!retained.has(`${row.close_lead_id}:${row.recipient_email.trim().toLowerCase()}`)) continue;
      if (extractReferencedInlineIds(row.rendered_body).some(id => !allowedInline.has(id))) {
        return { error: "A customized recipient message still references an inline visual you removed. Keep that visual or reset the customized message first." };
      }
    }
  }
  return saveEdit(user.id, parsed.data, { operation: "campaign", editId: parsed.data.editId, request: request.data, recipients: resolved.recipients, exclusions: resolved.excluded });
}

export async function editMessage(input: unknown): Promise<{ error?: string; campaignId?: string }> {
  const { user, db } = await requireMember();
  const parsed = messageSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid message changes." };
  const edit = parsed.data;
  if (!edit.reset) {
    const { data: campaign } = await db.from("campaigns").select("is_html,inline_attachment_ids").eq("id", edit.campaignId).eq("created_by", user.id).single();
    if (!campaign) return { error: "This campaign is no longer available." };
    try { validateMessage(edit.subject, edit.body, Boolean(campaign.is_html), campaign.inline_attachment_ids ?? []); }
    catch (error) { return { error: error instanceof Error ? error.message : "Invalid message." }; }
  }
  return saveEdit(user.id, edit, { operation: edit.reset ? "reset" : "message", editId: edit.editId, recipientId: edit.recipientId, subject: edit.subject, body: edit.body });
}

const recipientDeliverySchema = editSchema.extend({ recipientId: z.uuid(), cc: ccSchema.nullable(), attachmentIds: attachmentIdsSchema.nullable() }).strict();
export async function editDelivery(input: unknown): Promise<{ error?: string; campaignId?: string }> {
  const { user, db } = await requireMember();
  const parsed = recipientDeliverySchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid CC or attachment settings." };
  const edit = parsed.data;
  if (edit.attachmentIds) {
    const { data: campaign } = await db.from("campaigns").select("inline_attachment_ids").eq("id", edit.campaignId).eq("created_by", user.id).single();
    try { await validateAttachments(user.id, edit.attachmentIds, campaign?.inline_attachment_ids ?? []); }
    catch (error) { return { error: error instanceof Error ? error.message : "Attachments unavailable." }; }
  }
  return saveEdit(user.id, edit, { operation: "delivery", editId: edit.editId, recipientId: edit.recipientId, cc: edit.cc, attachmentIds: edit.attachmentIds });
}

async function saveEdit(userId: string, edit: z.infer<typeof editSchema>, payload: object) {
  const { data, error } = await adminClient().rpc("edit_outreach_draft", { p_user_id: userId, p_campaign_id: edit.campaignId, p_revision: edit.revision, p_edit: payload });
  if (error || typeof data !== "string") return { error: error?.message.includes("Draft changed") ? "This draft changed. Refresh and review the latest version before saving." : error?.message.includes("25 MB") ? "Combined attachments and inline visuals exceed 25 MB for one or more recipients." : error?.message.includes("Inline visual") ? error.message : error?.message.includes("Attachment") ? "An attachment is unavailable, duplicated, or not owned by this account." : "Changes could not be confirmed. Retry unchanged input or refresh to check the draft." };
  revalidatePath(`/campaigns/${edit.campaignId}`); revalidatePath(`/campaigns/${edit.campaignId}/edit`); revalidatePath("/");
  return { campaignId: data };
}

export async function confirm(_: string, form: FormData) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(form.get("campaignId"));
  const revision = z.coerce.number().int().positive().safeParse(form.get("revision"));
  if (!id.success || !revision.success || form.get("reviewed") !== "yes") return "Review the saved messages and check the confirmation box.";
  const mode = z.enum(["now", "scheduled"]).safeParse(form.get("sendMode") ?? "now");
  if (!mode.success) return "Choose send now or schedule for later.";
  if (mode.data === "scheduled") {
    const result = await scheduleCampaign({ campaignId: id.data, revision: revision.data, operationId: form.get("operationId"), operation: "schedule", schedule: { localTime: form.get("localTime"), timezone: form.get("timezone"), instant: form.get("instant") } });
    if (result.error) return result.error;
    redirect(`/campaigns/${id.data}`);
  }
  const { error } = await adminClient().rpc("confirm_outreach_revision", { p_user_id: user.id, p_campaign_id: id.data, p_revision: revision.data });
  if (error?.message.includes("Draft changed")) return "This draft changed. Refresh and review the updated messages before confirming.";
  if (error) return "Submission could not be confirmed. Refresh to check its status before retrying the same campaign.";
  revalidatePath(`/campaigns/${id.data}`);
  redirect(`/campaigns/${id.data}`);
}

const scheduleActionSchema = z.object({ campaignId: z.uuid(), revision: z.number().int().positive(), operationId: z.uuid(), operation: z.enum(["schedule", "reschedule", "withdraw"]), schedule: z.unknown().optional() }).strict();
export async function scheduleCampaign(input: unknown): Promise<{ error?: string; campaignId?: string }> {
  const { user } = await requireMember();
  const parsed = scheduleActionSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid schedule request. Refresh and try again." };
  const request = parsed.data;
  let schedule;
  if (request.operation !== "withdraw") {
    try { schedule = resolveSchedule(request.schedule); }
    catch (error) { return { error: error instanceof Error ? error.message : "Invalid send time." }; }
  }
  const { data, error } = await adminClient().rpc("manage_outreach_schedule", {
    p_user_id: user.id, p_campaign_id: request.campaignId, p_revision: request.revision,
    p_operation_id: request.operationId, p_operation: request.operation,
    p_scheduled_at: schedule?.instant ?? null, p_timezone: schedule?.timezone ?? null,
  });
  if (error || typeof data !== "string") {
    if (error?.message.includes("changed")) return { error: "This campaign changed. Refresh and review before continuing." };
    if (error?.message.includes("locked") || error?.message.includes("started")) return { error: "Sending is due or has started. This schedule can no longer be changed." };
    if (error?.message.includes("future")) return { error: "Choose a future send time." };
    if (error?.message.includes("sender")) return { error: "The reviewed sender is no longer active. Check Outlook before scheduling." };
    return { error: "Schedule changes could not be confirmed. Retry unchanged input or refresh to check the campaign." };
  }
  revalidatePath(`/campaigns/${request.campaignId}`); revalidatePath(`/campaigns/${request.campaignId}/edit`); revalidatePath("/");
  return { campaignId: data };
}
