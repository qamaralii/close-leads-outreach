import { requireMember } from "@/lib/auth";
import { loadContactDirectory } from "@/lib/contact-directory";
import { syncJobFields, type SyncJob } from "@/lib/lead-sync";
import { Composer } from "./ui";
import { AppShell } from "../shell";

export default async function Page() {
  const { db, user, isAdmin } = await requireMember();
  const [directory, latestSync, successSync, activeSync] = await Promise.all([
    loadContactDirectory(db, new URLSearchParams(), true, true),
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
      crumbs={[{ label: "Campaigns", href: "/" }, { label: "New campaign" }]}
      hideNewButton
    >
      <div className="page-head">
        <div>
          <h1>Create a campaign</h1>
          <p>Choose your recipients from Close, craft your message, and review every email before sending.</p>
        </div>
      </div>
      <Composer initialDirectory={initialDirectory} initialSync={initialSync} />
    </AppShell>
  );
}
