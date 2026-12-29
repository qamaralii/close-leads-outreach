import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireMember } from "@/lib/auth";
import { Controls } from "./controls";
import { AppShell } from "../../shell";
import { Icon } from "../../icons";
import { DeleteDraftButton, DuplicateCampaignButton } from "../../campaign-actions";
import { RecipientWorkbench, ReviewProvider } from "./message";
import { formatSchedule } from "@/lib/scheduling";
import { loadAttachments } from "@/lib/attachments";
import { formatFileSize, type Attachment, type Delivery } from "@/lib/delivery";
import { mediaFormatBadge } from "@/lib/html-email";
import { parsePageSize, REVIEW_PAGE_SIZES } from "@/lib/contact-directory";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string; limit?: string; focus?: string }>;
}) {
  const { db, user, isAdmin } = await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(id).success) notFound();
  const raw = Number(query.page ?? 0),
    page = Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  const pageSize = parsePageSize(query.limit, REVIEW_PAGE_SIZES, 8);
  const focusLast = query.focus === "last";

  const [campaignRes, connectionRes, recipientsRes] = await Promise.all([
    db
      .from("campaigns")
      .select(
        "id,status,revision,is_html,subject_template,app_request,source_campaign_id,send_mode,scheduled_at,timezone,sender_connection_id,sender_entity_snapshot,sender_account_snapshot,sender_mailbox_snapshot,expected_recipient_count,preview_exclusions,created_at,default_cc,default_attachment_ids,inline_attachment_ids",
      )
      .eq("id", id)
      .eq("created_by", user.id)
      .single(),
    db
      .from("outlook_connections")
      .select("id,status,composio_entity_id,composio_connected_account_id,mailbox_email")
      .eq("user_id", user.id)
      .maybeSingle(),
    db
      .from("campaign_recipients")
      .select("id,recipient_email,rendered_subject,rendered_body,status,error,customized,cc_override,attachment_ids_override")
      .eq("campaign_id", id)
      .order("id")
      .range(page * pageSize, page * pageSize + pageSize - 1),
  ]);

  const { data: campaign, error } = campaignRes;
  if (error || !campaign) notFound();
  const connection = connectionRes.data;
  const senderMatches =
    connection?.status === "active" &&
    connection.id === campaign.sender_connection_id &&
    connection.composio_entity_id === campaign.sender_entity_snapshot &&
    connection.composio_connected_account_id === campaign.sender_account_snapshot &&
    connection.mailbox_email.trim().toLowerCase() === campaign.sender_mailbox_snapshot.trim().toLowerCase();

  const totalPages = Math.max(1, Math.ceil(campaign.expected_recipient_count / pageSize));
  if (page >= totalPages) {
    const params = new URLSearchParams({ page: String(totalPages - 1) });
    if (pageSize !== 8) params.set("limit", String(pageSize));
    redirect(`/campaigns/${id}?${params}`);
  }

  const { data: recipients, error: recipientsError } = recipientsRes;
  const defaults: Delivery = {
    cc: campaign.default_cc ?? [],
    attachmentIds: campaign.default_attachment_ids ?? [],
  };
  const inlineIds: string[] = campaign.inline_attachment_ids ?? [];
  const fileIds = [
    ...new Set<string>([
      ...defaults.attachmentIds,
      ...inlineIds,
      ...(recipients ?? []).flatMap(r => r.attachment_ids_override ?? []),
    ]),
  ];
  let files: Attachment[] = [],
    attachmentError = false;
  const [filesOutcome, sourceCampaignRes] = await Promise.all([
    loadAttachments(user.id, fileIds).then(
      data => ({ ok: true as const, data }),
      () => ({ ok: false as const, data: [] as Attachment[] }),
    ),
    campaign.source_campaign_id
      ? db
          .from("campaigns")
          .select("id,subject_template")
          .eq("id", campaign.source_campaign_id)
          .eq("created_by", user.id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  if (filesOutcome.ok) files = filesOutcome.data;
  else attachmentError = true;
  const sourceCampaign = sourceCampaignRes.data as { id: string; subject_template: string } | null;
  const inlineFiles = inlineIds
    .map(fileId => files.find(f => f.id === fileId))
    .filter((file): file is Attachment => Boolean(file));
  const polling =
    campaign.status === "scheduled" ||
    (campaign.status === "submitted" &&
      (totalPages > 1 || Boolean(recipients?.some(r => r.status === "queued" || r.status === "sending"))));

  const reasonLabels: Record<string, string> = {
    missing_or_invalid_email: "Missing or invalid email",
    suppressed: "Previously suppressed",
    close_unsubscribed: "Unsubscribed in Close",
    already_sent_in_source: "Already sent in prior campaign",
    duplicate_email: "Duplicate email",
    missing_contact: "Contact no longer available",
    missing_placeholder_data: "Missing personalization data",
  };

  const title =
    campaign.status === "draft"
      ? "Review saved preview"
      : campaign.status === "scheduled"
        ? "Scheduled campaign"
        : "Campaign results";

  return (
    <AppShell
      userEmail={user.email ?? ""}
      isAdmin={isAdmin}
      crumbs={[{ label: "Campaigns", href: "/" }, { label: title }]}
      outlookConnected={connection?.status === "active"}
    >
      <ReviewProvider key={`${id}:${campaign.revision}:${campaign.status}`}>
        <div className="page-head">
          <div>
            <span className="eyebrow">
              {campaign.status === "draft" ? `Draft · Version ${campaign.revision}` : "Campaign activity"}
            </span>
            <h1>{title}</h1>
            <p>
              {campaign.status === "draft"
                ? "Inspect every personalized email in full below, edit individual recipients if needed, then confirm delivery."
                : campaign.status === "scheduled"
                  ? "Confirmed for future delivery. You can reschedule, edit, or cancel until send time."
                  : "Track recipient-level status and inspect the exact saved emails."}
            </p>
          </div>
          <div className="row">
            {campaign.status === "draft" && campaign.app_request && (
              <Link className="button secondary" href={`/campaigns/${id}/edit`}>
                <Icon name="edit" size={15} />
                {campaign.expected_recipient_count === 0 ? "Select contacts & edit" : "Edit campaign"}
              </Link>
            )}
            <DuplicateCampaignButton campaignId={id} label="Duplicate campaign" />
            {campaign.status === "draft" && (
              <DeleteDraftButton campaignId={id} subject={campaign.subject_template} redirectToHome />
            )}
          </div>
        </div>

        <section className="card">
          <div className="card-head">
            <div>
              <span className="card-label">Campaign overview</span>
              <span className="campaign-id">{id}</span>
            </div>
            <div className="row">
              <span className={`tag${campaign.is_html ? " tag-brand" : ""}`}>
                {campaign.is_html ? "HTML email" : "Plain text"}
              </span>
              <span className={`badge badge-${campaign.status}`}>{campaign.status}</span>
            </div>
          </div>

          <div className="campaign-facts">
            <div>
              <span>Sender</span>
              <strong>{campaign.sender_mailbox_snapshot}</strong>
            </div>
            <div>
              <span>Recipients</span>
              <strong>{campaign.expected_recipient_count.toLocaleString()}</strong>
            </div>
            <div>
              <span>Created</span>
              <strong>
                {new Date(campaign.created_at).toLocaleDateString(undefined, {
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                })}
              </strong>
            </div>
            {campaign.scheduled_at && campaign.timezone && (
              <div>
                <span>Scheduled start</span>
                <strong>{formatSchedule(campaign.scheduled_at, campaign.timezone)}</strong>
                <small>{campaign.timezone.replaceAll("_", " ")}</small>
              </div>
            )}
            {sourceCampaign && (
              <div>
                <span>Duplicated from</span>
                <strong>
                  <Link href={`/campaigns/${sourceCampaign.id}`}>{sourceCampaign.subject_template}</Link>
                </strong>
                <small>Tracks prior sent recipients</small>
              </div>
            )}
          </div>

          <div className="delivery-summary">
            <div>
              <span className="card-label">Default CC</span>
              <p>{defaults.cc.join(", ") || "None"}</p>
            </div>
            <div>
              <span className="card-label">Default attachments</span>
              {defaults.attachmentIds.length ? (
                <ul>
                  {defaults.attachmentIds.map(fileId => {
                    const file = files.find(f => f.id === fileId);
                    return (
                      <li key={fileId}>
                        <a href={`/api/attachments/${fileId}`} target="_blank" rel="noreferrer">
                          {file?.name || "Unavailable attachment"}
                        </a>
                        {file && <small> · {formatFileSize(file.size_bytes)}</small>}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p>None</p>
              )}
            </div>
            {campaign.is_html && (
              <div>
                <span className="card-label">Embedded visuals (CID)</span>
                {inlineIds.length ? (
                  <ul>
                    {inlineIds.map(fileId => {
                      const file = files.find(f => f.id === fileId);
                      const badge = file ? mediaFormatBadge(file.content_type, file.name) : null;
                      return (
                        <li key={fileId}>
                          <a href={`/api/attachments/${fileId}`} target="_blank" rel="noreferrer">
                            {file?.name || "Unavailable visual"}
                          </a>
                          {file && <small> · {formatFileSize(file.size_bytes)}</small>}
                          {badge && (
                            <>
                              {" "}
                              <span className={`badge badge-${badge.tone}`}>{badge.label}</span>
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p>None</p>
                )}
              </div>
            )}
          </div>

          {attachmentError && (
            <p className="error" role="alert">
              Could not load one or more attachments. Reopen the draft editor and replace unavailable files before confirming.
            </p>
          )}
          {!senderMatches && (
            <p className="error">
              The saved sender is disconnected or has changed. Queued recipients are blocked from new send authorization.{" "}
              <Link href="/settings/outlook">Check Outlook</Link> and create a new preview for unsent messages. Already dispatched messages are not recalled.
            </p>
          )}
          {campaign.status === "draft" && campaign.expected_recipient_count === 0 ? (
            <div className="notice" style={{ marginTop: 14, display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
              <span>This autosaved draft has no recipients yet. Select contacts to render previews before sending or scheduling.</span>
              <Link className="button small" href={`/campaigns/${id}/edit`}>
                <Icon name="users" size={14} />
                Select contacts
              </Link>
            </div>
          ) : !recipientsError && recipients?.length ? (
            <Controls
              id={id}
              revision={campaign.revision}
              draft={campaign.status === "draft"}
              scheduled={campaign.status === "scheduled"}
              scheduledAt={campaign.scheduled_at}
              timezone={campaign.timezone}
              locked={!!campaign.scheduled_at && Date.parse(campaign.scheduled_at) <= Date.now()}
              blocked={!senderMatches || attachmentError}
              polling={polling}
            />
          ) : (
            <p className="error">Load the saved messages before confirming.</p>
          )}
        </section>

        {Array.isArray(campaign.preview_exclusions) && campaign.preview_exclusions.length > 0 && (
          <details className="disclosure">
            <summary>
              <span className="disclosure-title">
                <Icon name="alert" size={16} />
                <span>
                  {campaign.preview_exclusions.length}{" "}
                  {campaign.preview_exclusions.length === 1 ? "contact was" : "contacts were"} excluded from this preview
                </span>
              </span>
              <span className="tag">View reasons</span>
            </summary>
            <div className="disclosure-body">
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {campaign.preview_exclusions.map((e: { close_lead_id: string; reason: string }, idx: number) => (
                  <li key={`${e.close_lead_id}:${idx}`} style={{ marginBottom: 4 }}>
                    <code>{e.close_lead_id}</code>{" "}
                    <strong>{reasonLabels[e.reason] || e.reason.replaceAll("_", " ")}</strong>
                  </li>
                ))}
              </ul>
            </div>
          </details>
        )}

        {recipientsError && <p className="error">Could not load saved recipients. Refresh before confirming.</p>}

        {recipients && recipients.length > 0 && (
          <RecipientWorkbench
            recipients={recipients}
            campaignId={id}
            revision={campaign.revision}
            draft={campaign.status === "draft"}
            isHtml={Boolean(campaign.is_html)}
            defaults={defaults}
            files={files}
            inlineFiles={inlineFiles}
            page={page}
            pageSize={pageSize}
            hasExplicitLimit={Boolean(query.limit)}
            initialFocusLast={focusLast}
            totalPages={totalPages}
            totalRecipients={campaign.expected_recipient_count}
          />
        )}
      </ReviewProvider>
    </AppShell>
  );
}
