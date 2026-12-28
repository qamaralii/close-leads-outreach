"use client";

import { useEffect, useRef, useState } from "react";
import type { DirectorySummary } from "@/lib/contact-directory";
import { syncLabel, syncRunning, type SyncJob } from "@/lib/lead-sync";
import { Icon } from "../icons";

export function SyncControls({
  onCompleted,
  initialSync,
  summary,
  matchingCount,
  filtered,
}: {
  onCompleted: () => void;
  initialSync?: { job: SyncJob | null; lastSuccess: SyncJob | null };
  summary: DirectorySummary | null;
  matchingCount: number;
  filtered: boolean;
}) {
  const [job, setJob] = useState<SyncJob | null>(initialSync?.job ?? null);
  const [lastSuccess, setLastSuccess] = useState<SyncJob | null>(initialSync?.lastSuccess ?? null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(Boolean(initialSync));
  const completion = useRef<string | null | undefined>(
    initialSync ? (initialSync.lastSuccess ? `${initialSync.lastSuccess.id}:${initialSync.lastSuccess.finished_at}` : null) : undefined,
  );
  const request = useRef<{ id: string; retryId: string | null } | null>(null);
  const mounted = useRef(true);
  const statusSequence = useRef(0);
  const running = syncRunning(job);

  async function status() {
    const sequence = ++statusSequence.current;
    const response = await fetch("/api/lead-sync", { cache: "no-store" });
    if (!response.ok) throw Error("Sync status unavailable. Try again shortly.");
    const data = await response.json();
    if (!mounted.current || sequence !== statusSequence.current) return;
    setJob(data.job);
    setLastSuccess(data.lastSuccess);
    setLoaded(true);
    const marker = data.lastSuccess ? `${data.lastSuccess.id}:${data.lastSuccess.finished_at}` : null;
    if (completion.current !== undefined && marker !== null && marker !== completion.current) onCompleted();
    completion.current = marker;
  }

  useEffect(() => {
    mounted.current = true;
    let stopped = false, active = false;
    const update = async () => {
      if (active || stopped) return;
      active = true;
      try {
        await status();
        if (!stopped) setError("");
      } catch {
        if (!stopped) setError("Sync status unavailable. Check your connection or try again shortly.");
      } finally {
        active = false;
      }
    };
    if (!loaded) void update();
    const timer = setInterval(() => {
      void update();
    }, running ? 5000 : 30000);
    return () => {
      stopped = true;
      mounted.current = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCompleted, running, loaded]);

  async function start(retryId: string | null = null) {
    setPending(true);
    setError("");
    if (!request.current || request.current.retryId !== retryId) request.current = { id: crypto.randomUUID(), retryId };
    try {
      const response = await fetch("/api/lead-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: request.current.id, retryJobId: retryId }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Could not start sync.");
      setJob(current => ({ ...(current ?? {}), id: data.jobId, status: "queued" } as SyncJob));
      await status();
      request.current = null;
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "Response lost. Check status before retrying.");
    } finally {
      if (mounted.current) setPending(false);
    }
  }

  return (
    <>
      <div className="sync-bar">
        <div className="sync-bar-left">
          <div className="sync-bar-stats" aria-live="polite">
            {summary ? (
              <>
                <strong>
                  {filtered
                    ? `${matchingCount.toLocaleString()} of ${summary.totalContacts.toLocaleString()} contacts`
                    : `${summary.totalContacts.toLocaleString()} contacts`}
                </strong>
                <span>·</span>
                <span>{summary.emailableContacts.toLocaleString()} with email</span>
                <span>·</span>
                <span>{summary.totalCompanies.toLocaleString()} companies</span>
              </>
            ) : (
              <strong>Close contact directory</strong>
            )}
          </div>
          {lastSuccess?.finished_at && (
            <span className="tag" title={`Last Close sync: ${new Date(lastSuccess.finished_at).toLocaleString()}`}>
              Synced{" "}
              {new Date(lastSuccess.finished_at).toLocaleDateString(undefined, {
                day: "numeric",
                month: "short",
              })}{" "}
              {new Date(lastSuccess.finished_at).toLocaleTimeString(undefined, {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          )}
        </div>
        <div className="row">
          {job?.status === "failed" && (
            <button type="button" className="quiet small" disabled={pending} onClick={() => void start(job.id)}>
              Retry failed sync
            </button>
          )}
          <button
            type="button"
            className="secondary small"
            disabled={pending || running || !loaded}
            onClick={() => void start()}
          >
            <Icon name="refresh" size={14} />
            {pending ? "Starting sync…" : running ? "Syncing from Close…" : "Sync from Close"}
          </button>
        </div>
      </div>
      {(running || job?.status === "failed") && job && (
        <div className={`sync-progress-strip${job.status === "failed" ? " sync-failed" : ""}`} role="status">
          <strong>{syncLabel(job)}</strong>
          {job.status === "importing" && job.total_rows && (
            <progress max={job.total_rows} value={job.rows_processed} aria-label="Lead import progress" />
          )}
          {job.error && <div>{job.error}</div>}
          {job.status === "failed" && job.rows_processed > 0 && (
            <div>
              {job.rows_processed.toLocaleString()} leads were refreshed before the failure. Retry resumes this export; Sync from Close starts a fresh one.
            </div>
          )}
          {running && <div>Shared across the workspace. You can keep working while this runs.</div>}
        </div>
      )}
      {error && (
        <p className="error" role="alert" style={{ margin: "12px 20px" }}>
          {error}
        </p>
      )}
    </>
  );
}
