import { z } from "zod";
import { requireMember } from "@/lib/auth";
import { loadCampaignLineageSummary, loadContactDirectory } from "@/lib/contact-directory";
import { loadAttachments } from "@/lib/attachments";
import { syncJobFields, type SyncJob } from "@/lib/lead-sync";
import { Composer, type DuplicateSource } from "./ui";
import { AppShell } from "../shell";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const [{ db, user, isAdmin }, query] = await Promise.all([requireMember(), searchParams]);
  const fromId = query.from && z.uuid().safeParse(query.from).success ? query.from : null;

  let duplicateSource: DuplicateSource | undefined;
  let initialDirectoryParams = new URLSearchParams();

  if (fromId) {
    const [sourceRes, lineage] = await Promise.all([
      db
        .from("campaigns")
        .select(
          "id,subject_template,body_template,is_html,default_cc,default_attachment_ids,inline_attachment_ids",
        )
        .eq("id", fromId)
        .eq("created_by", user.id)
        .maybeSingle(),
      loadCampaignLineageSummary(db, fromId),
    ]);
    if (sourceRes.data && lineage) {
      const source = sourceRes.data;
      const candidateAttachIds: string[] = source.default_attachment_ids ?? [];
      const candidateInlineIds: string[] = source.is_html ? (source.inline_attachment_ids ?? []) : [];
      const allCandidateIds = [...new Set([...candidateAttachIds, ...candidateInlineIds])];
      let validIds = new Set<string>();
      if (allCandidateIds.length > 0) {
        try {
          const loaded = await loadAttachments(user.id, allCandidateIds);
          validIds = new Set(loaded.map(f => f.id));
        } catch {
          validIds = new Set();
        }
      }
      duplicateSource = {
        lineage,
        subject: source.subject_template,
        body: source.body_template,
        isHtml: Boolean(source.is_html),
        cc: source.default_cc ?? [],
        attachmentIds: candidateAttachIds.filter(id => validIds.has(id)),
        inlineAttachmentIds: candidateInlineIds.filter(id => validIds.has(id)),
      };
      initialDirectoryParams = new URLSearchParams({ excludeCampaign: fromId });
    }
  }

  const [directory, latestSync, successSync, activeSync] = await Promise.all([
    loadContactDirectory(db, initialDirectoryParams, true, true),
    db.from("close_lead_sync_jobs").select(syncJobFields).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("close_lead_sync_jobs").select(syncJobFields).eq("status", "completed").order("finished_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("close_lead_sync_jobs").select(syncJobFields).in("status", ["queued", "exporting", "downloading", "importing", "retrying"]).limit(1).maybeSingle(),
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
      crumbs={[
        { label: "Campaigns", href: "/" },
        { label: duplicateSource ? "Duplicate campaign" : "New campaign" },
      ]}
      hideNewButton
    >
      <div className="page-head">
        <div>
          {duplicateSource && (
            <span className="eyebrow">
              Duplicated · Wave {duplicateSource.lineage.chain_depth + 1}
            </span>
          )}
          <h1>{duplicateSource ? "Duplicate campaign" : "Create a campaign"}</h1>
          <p>
            {duplicateSource
              ? "Your copied message, visuals, CC, and attachments are ready. Pick your next batch of contacts below."
              : "Choose your recipients from Close, craft your message, and review every email before sending."}
          </p>
        </div>
      </div>
      <Composer
        key={duplicateSource ? `dup:${duplicateSource.lineage.source_campaign_id}` : "new"}
        duplicateSource={duplicateSource}
        initialDirectory={initialDirectory}
        initialSync={initialSync}
      />
    </AppShell>
  );
}
