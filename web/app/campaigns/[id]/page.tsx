import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireMember } from "@/lib/auth";
import { Controls } from "./controls";
import { Navigation } from "../../navigation";
import { MessageCard, ReviewProvider } from "./message";
import { formatSchedule } from "@/lib/scheduling";
import { loadAttachments } from "@/lib/attachments";
import { formatFileSize, type Attachment, type Delivery } from "@/lib/delivery";
import { mediaFormatBadge } from "@/lib/html-email";
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const { db, user } = await requireMember();
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(id).success) notFound();
  const raw = Number(query.page ?? 0), page = Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  const [campaignRes, connectionRes, recipientsRes] = await Promise.all([
    db.from("campaigns").select("id,status,revision,is_html,app_request,send_mode,scheduled_at,timezone,sender_connection_id,sender_entity_snapshot,sender_account_snapshot,sender_mailbox_snapshot,expected_recipient_count,preview_exclusions,created_at,default_cc,default_attachment_ids,inline_attachment_ids").eq("id", id).eq("created_by", user.id).single(),
    db.from("outlook_connections").select("id,status,composio_entity_id,composio_connected_account_id,mailbox_email").eq("user_id", user.id).maybeSingle(),
    db.from("campaign_recipients").select("id,recipient_email,rendered_subject,rendered_body,status,error,customized,cc_override,attachment_ids_override").eq("campaign_id", id).order("id").range(page * 25, page * 25 + 24),
  ]);
  const { data: campaign, error } = campaignRes;
  if (error || !campaign) notFound();
  const connection = connectionRes.data;
  const senderMatches = connection?.status === "active" && connection.id === campaign.sender_connection_id && connection.composio_entity_id === campaign.sender_entity_snapshot && connection.composio_connected_account_id === campaign.sender_account_snapshot && connection.mailbox_email.trim().toLowerCase() === campaign.sender_mailbox_snapshot.trim().toLowerCase();
  const totalPages = Math.max(1, Math.ceil(campaign.expected_recipient_count / 25));
  if (page >= totalPages) redirect(`/campaigns/${id}?page=${totalPages - 1}`);
  const { data: recipients, error: recipientsError } = recipientsRes;
  const defaults: Delivery = { cc: campaign.default_cc ?? [], attachmentIds: campaign.default_attachment_ids ?? [] };
  const inlineIds: string[] = campaign.inline_attachment_ids ?? [];
  const fileIds = [...new Set<string>([...defaults.attachmentIds, ...inlineIds, ...(recipients ?? []).flatMap(r => r.attachment_ids_override ?? [])])];
  let files: Attachment[] = [], attachmentError = false;
  try { files = await loadAttachments(user.id, fileIds); } catch { attachmentError = true; }
  const inlineFiles = inlineIds.map(fileId => files.find(f => f.id === fileId)).filter((file): file is Attachment => Boolean(file));
  const polling = campaign.status === "scheduled" || (campaign.status === "submitted" && (totalPages > 1 || Boolean(recipients?.some(r => r.status === "queued" || r.status === "sending"))));
  const reasonLabels: Record<string, string> = { missing_or_invalid_email: "Missing or invalid email", suppressed: "Previously suppressed", duplicate_email: "Duplicate email", missing_contact: "Contact no longer available", missing_placeholder_data: "Missing personalization data" };
  return <ReviewProvider key={`${id}:${campaign.revision}:${campaign.status}`}><Navigation current="campaigns" /><div className="page-heading"><div><div className="eyebrow">{campaign.status === "draft" ? `Review & confirm · Version ${campaign.revision}` : "Campaign activity"}</div><h1>{campaign.status === "draft" ? "Review saved preview" : campaign.status === "scheduled" ? "Scheduled campaign" : "Campaign results"}</h1><p>{campaign.status === "draft" ? "Check the saved recipients and personalized messages before confirming delivery." : campaign.status === "scheduled" ? "Your campaign is confirmed for later. You stay in control until send time." : "Track the latest outcome for each recipient."}</p></div>{campaign.status === "draft" && campaign.app_request && <Link className="button secondary" href={`/campaigns/${id}/edit`}>Edit campaign</Link>}</div><section className="campaign-summary"><div className="panel-heading"><div><span className="card-label">Campaign overview</span><h2>{campaign.status === "draft" ? "Ready for your review" : campaign.status === "scheduled" ? "Delivery is scheduled" : "Delivery activity"}</h2></div><div className="row"><span className="badge">{campaign.is_html ? "HTML email" : "Plain text"}</span><span className={`badge badge-${campaign.status}`}>{campaign.status}</span></div></div><div className="campaign-facts"><div><span>Sender</span><strong>{campaign.sender_mailbox_snapshot}</strong></div><div><span>Recipients</span><strong>{campaign.expected_recipient_count.toLocaleString()}</strong></div><div><span>Created</span><strong>{new Date(campaign.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</strong></div>{campaign.scheduled_at && campaign.timezone && <div><span>Scheduled start</span><strong>{formatSchedule(campaign.scheduled_at, campaign.timezone)}</strong><small>{campaign.timezone.replaceAll("_", " ")}</small></div>}</div><small className="campaign-id">Campaign ID · {id}</small>
    <div className="delivery-summary"><div><span className="card-label">Default CC</span><p>{defaults.cc.join(", ") || "None"}</p></div><div><span className="card-label">Default attachments</span>{defaults.attachmentIds.length ? <ul>{defaults.attachmentIds.map(fileId => { const file = files.find(f => f.id === fileId); return <li key={fileId}><a href={`/api/attachments/${fileId}`} target="_blank" rel="noreferrer">{file?.name || "Unavailable attachment"}</a>{file && <small> · {formatFileSize(file.size_bytes)}</small>}</li>; })}</ul> : <p>None</p>}</div>{campaign.is_html && <div><span className="card-label">Embedded visuals (CID)</span>{inlineIds.length ? <ul>{inlineIds.map(fileId => { const file = files.find(f => f.id === fileId); const badge = file ? mediaFormatBadge(file.content_type, file.name) : null; return <li key={fileId}><a href={`/api/attachments/${fileId}`} target="_blank" rel="noreferrer">{file?.name || "Unavailable visual"}</a>{file && <small> · {formatFileSize(file.size_bytes)}</small>}{badge && <> <span className={`badge badge-${badge.tone}`}>{badge.label}</span></>}</li>; })}</ul> : <p>None</p>}</div>}</div>
    {attachmentError && <p className="error" role="alert">Could not load one or more attachments. Reopen the draft editor and replace unavailable files before confirming.</p>}
    {!senderMatches && <p className="error">The saved sender is disconnected or has changed. Any queued recipients are blocked from new send authorization. <Link href="/settings/outlook">Check Outlook</Link> and create a new preview for unsent messages. Already dispatched messages are not recalled.</p>}
    {!recipientsError && recipients?.length ? <Controls id={id} revision={campaign.revision} draft={campaign.status === "draft"} scheduled={campaign.status === "scheduled"} scheduledAt={campaign.scheduled_at} timezone={campaign.timezone} locked={!!campaign.scheduled_at && Date.parse(campaign.scheduled_at) <= Date.now()} blocked={!senderMatches || attachmentError} polling={polling} /> : <p className="error">Load the saved messages before confirming.</p>}</section>
    {Array.isArray(campaign.preview_exclusions) && campaign.preview_exclusions.length > 0 && <details className="exclusions"><summary>{campaign.preview_exclusions.length} contact{campaign.preview_exclusions.length === 1 ? " was" : "s were"} excluded from this preview</summary><ul>{campaign.preview_exclusions.map((e: {close_lead_id:string;reason:string}, idx: number) => <li key={`${e.close_lead_id}:${idx}`}><span>{e.close_lead_id}</span><strong>{reasonLabels[e.reason] || e.reason.replaceAll("_", " ")}</strong></li>)}</ul></details>}
    {recipientsError && <p className="error">Could not load saved recipients. Refresh before confirming.</p>}
    {recipients?.map(r => <MessageCard key={`${r.id}:${campaign.revision}`} recipient={r} campaignId={id} revision={campaign.revision} draft={campaign.status === "draft"} isHtml={Boolean(campaign.is_html)} defaults={defaults} files={files} inlineFiles={inlineFiles} />)}
    <nav className="review-pagination" aria-label="Message pages">{page > 0 ? <Link className="button secondary" href={`?page=${page - 1}`}>Previous</Link> : <span className="button secondary disabled" aria-disabled="true">Previous</span>}<span>Showing page <strong>{page + 1}</strong> of <strong>{totalPages}</strong><small>{campaign.expected_recipient_count.toLocaleString()} total recipients</small></span>{page + 1 < totalPages ? <Link className="button secondary" href={`?page=${page + 1}`}>Next</Link> : <span className="button secondary disabled" aria-disabled="true">Next</span>}</nav></ReviewProvider>;
}
