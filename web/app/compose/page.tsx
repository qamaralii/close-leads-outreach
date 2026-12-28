import { requireMember } from "@/lib/auth";
import { loadContactDirectory } from "@/lib/contact-directory";
import { syncJobFields, type SyncJob } from "@/lib/lead-sync";
import { Composer } from "./ui";
import { Navigation } from "../navigation";

export default async function Page() {
  const { db } = await requireMember();
  const [directory, latestSync, successSync, activeSync] = await Promise.all([
    loadContactDirectory(db, new URLSearchParams(), true),
    db.from("close_lead_sync_jobs").select(syncJobFields).order("updated_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("close_lead_sync_jobs").select(syncJobFields).eq("status", "completed").order("finished_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("close_lead_sync_jobs").select(syncJobFields).in("status", ["queued", "exporting", "downloading", "importing", "retrying"]).limit(1).maybeSingle(),
  ]);
  const initialDirectory = !directory.error && directory.data
    ? { contacts: directory.data, count: directory.count, summary: directory.summary }
    : undefined;
  const initialSync = !latestSync.error && !successSync.error && !activeSync.error
    ? { job: (activeSync.data ?? latestSync.data) as SyncJob | null, lastSuccess: successSync.data as SyncJob | null }
    : undefined;
  return (
    <>
      <Navigation current="compose" />
      <div className="page-heading">
        <div>
          <div className="eyebrow">New campaign</div>
          <h1>Create a campaign</h1>
          <p>Select your contacts and write a message, then review before sending.</p>
        </div>
      </div>
      <Composer initialDirectory={initialDirectory} initialSync={initialSync} />
    </>
  );
}
