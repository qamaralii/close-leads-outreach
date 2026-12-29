import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { requireMember } from "@/lib/auth";
import { draftRequestSchema } from "@/lib/preview";
import { loadCampaignLineageSummary, loadContactDirectory } from "@/lib/contact-directory";
import { syncJobFields, type SyncJob } from "@/lib/lead-sync";
import { Composer } from "../../../compose/ui";
import { AppShell } from "../../../shell";
import { DeleteDraftButton } from "../../../campaign-actions";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { db, user, isAdmin } = await requireMember();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [campaignRes, savedContactsRes, latestSync, successSync, activeSync] = await Promise.all([
    db.from("campaigns").select("id,status,revision,subject_template,app_request,source_campaign_id,sender_mailbox_snapshot").eq("id", id).eq("created_by", user.id).single(),
    db.from("campaign_recipients").select("contact_key,close_lead_id,recipient_name,recipient_email").eq("campaign_id", id).order("id").range(0, 999),
    db.from("close_lead_sync_jobs").select(syncJobFields).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("close_lead_sync_jobs").select(syncJobFields).eq("status", "completed").order("finished_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("close_lead_sync_jobs").select(syncJobFields).in("status", ["queued", "exporting", "downloading", "importing", "retrying"]).limit(1).maybeSingle(),
  ]);
  const campaign = campaignRes.data;
  if (!campaign) notFound();
  if (campaign.status !== "draft") redirect(`/campaigns/${id}`);
  const request = draftRequestSchema.safeParse(campaign.app_request);
  if (!request.success) {
    return (
      <AppShell
        userEmail={user.email ?? ""}
        isAdmin={isAdmin}
        crumbs={[{ label: "Campaigns", href: "/" }, { label: "Review", href: `/campaigns/${id}` }, { label: "Edit draft" }]}
      >
        <section className="card">
          <p className="error">
            This legacy draft has no saved composer selection. Individual messages can still be edited on the review page.
          </p>
          <Link className="button secondary" href={`/campaigns/${id}`}>
            Back to review
          </Link>
        </section>
      </AppShell>
    );
  }
  const sourceCampaignId = campaign.source_campaign_id ?? request.data.sourceCampaignId ?? null;
  const excludePriorInitial = Boolean(sourceCampaignId && request.data.excludePriorSent);
  const [directory, sourceLineage] = await Promise.all([
    loadContactDirectory(
      db,
      excludePriorInitial && sourceCampaignId
        ? new URLSearchParams({ excludeCampaign: sourceCampaignId })
        : new URLSearchParams(),
      true,
      true,
    ),
    sourceCampaignId ? loadCampaignLineageSummary(db, sourceCampaignId) : Promise.resolve(null),
  ]);
  const initialDirectory = !directory.error && directory.data
    ? { contacts: directory.data, count: directory.count, summary: directory.summary, facets: directory.facets }
    : undefined;
  const initialSync = !latestSync.error && !successSync.error && !activeSync.error
    ? { job: (activeSync.data ?? latestSync.data) as SyncJob | null, lastSuccess: successSync.data as SyncJob | null }
    : undefined;

  return (
    <AppShell
      userEmail={user.email ?? ""}
      isAdmin={isAdmin}
      crumbs={[{ label: "Campaigns", href: "/" }, { label: `Draft v${campaign.revision}`, href: `/campaigns/${id}` }, { label: "Edit" }]}
      hideNewButton
    >
      <div className="page-head">
        <div>
          <span className="eyebrow">
            {sourceLineage
              ? `Saved duplicate draft · Wave ${sourceLineage.chain_depth + 1} · Version ${campaign.revision}`
              : `Edit draft · Version ${campaign.revision}`}
          </span>
          <h1>{request.data.leadIds.length === 0 && sourceLineage ? "Duplicate campaign" : "Edit campaign"}</h1>
          <p>
            {request.data.leadIds.length === 0 && sourceLineage
              ? `Autosaved as a draft. Your message, visuals, CC, and attachments are copied — select contacts below. Sender: ${campaign.sender_mailbox_snapshot}`
              : `Update contacts, content, or delivery defaults, then review again. Sender: ${campaign.sender_mailbox_snapshot}`}
          </p>
        </div>
        <DeleteDraftButton campaignId={id} subject={campaign.subject_template} redirectToHome />
      </div>
      <Composer
        key={`${id}:${campaign.revision}`}
        draft={{
          id,
          revision: campaign.revision,
          ...request.data,
          sourceLineage,
          savedContacts: savedContactsRes.data ?? [],
        }}
        initialDirectory={initialDirectory}
        initialSync={initialSync}
      />
    </AppShell>
  );
}
