"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { PriorRecipientRow, PriorRecipientsPayload } from "@/lib/prior-recipients";
import { inferFirstNameFromEmail } from "@/lib/preview";
import { Icon } from "../icons";

function formatDateTime(value: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function PriorRecipientsDrawer({
  open,
  sourceCampaignId,
  excludePriorSent,
  isSelected,
  onClose,
  onToggleExclude,
  onToggleSelectRecipient,
}: {
  open: boolean;
  sourceCampaignId: string | null;
  excludePriorSent: boolean;
  isSelected: (key: string, closeLeadId: string) => boolean;
  onClose: () => void;
  onToggleExclude: () => void;
  onToggleSelectRecipient: (recipient: PriorRecipientRow) => void;
}) {
  const [data, setData] = useState<PriorRecipientsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (!open || !sourceCampaignId) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(`/api/campaigns/${encodeURIComponent(sourceCampaignId)}/prior-recipients`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async res => {
        if (!res.ok) throw Error();
        return (await res.json()) as PriorRecipientsPayload;
      })
      .then(payload => {
        if (!controller.signal.aborted) setData(payload);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Could not load previously sent contacts.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [open, sourceCampaignId]);

  useEffect(() => {
    if (!open) {
      setSearch("");
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const needle = search.trim().toLowerCase();
    if (!needle) return data.recipients;
    return data.recipients.filter(r =>
      (r.recipient_name ?? "").toLowerCase().includes(needle) ||
      r.recipient_email.toLowerCase().includes(needle) ||
      (r.company_name ?? "").toLowerCase().includes(needle) ||
      r.campaign_subject.toLowerCase().includes(needle),
    );
  }, [data, search]);

  const statusCounts = useMemo(() => {
    const counts = { submitted: 0, queued: 0, sending: 0 };
    for (const r of data?.recipients ?? []) {
      if (r.status === "submitted") counts.submitted += 1;
      else if (r.status === "queued") counts.queued += 1;
      else if (r.status === "sending") counts.sending += 1;
    }
    return counts;
  }, [data]);

  if (!open || !sourceCampaignId) return null;

  const waveCount = data?.campaigns.length ?? 1;
  const totalCount = data?.recipients.length ?? 0;

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Previously sent contacts"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="contact-drawer">
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <span className="eyebrow">
              {waveCount === 1 ? "Original campaign" : `${waveCount} prior waves`}
            </span>
            <h2 style={{ margin: "2px 0 0" }}>
              Previously sent contacts{data ? ` (${totalCount.toLocaleString()})` : ""}
            </h2>
            <p className="muted" style={{ margin: "3px 0 0", fontSize: 13 }}>
              {excludePriorSent
                ? "Excluded from this duplicate by default. Select any contact below or switch to include all."
                : "Currently included in your directory (tagged “Sent before”)."}
            </p>
          </div>
          <button type="button" className="quiet" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="drawer-body">
          {loading ? (
            <div className="empty-state" role="status">
              Loading previously sent contacts…
            </div>
          ) : error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : !data || data.recipients.length === 0 ? (
            <div className="empty-state">
              <p className="muted">No contacts were sent or scheduled in this campaign lineage yet.</p>
            </div>
          ) : (
            <>
              <div className="prior-drawer-toolbar">
                <div className="row" style={{ justifyContent: "space-between", width: "100%" }}>
                  <div className="row" style={{ gap: 6 }}>
                    {statusCounts.submitted > 0 && (
                      <span className="badge badge-submitted">{statusCounts.submitted} submitted</span>
                    )}
                    {statusCounts.queued > 0 && (
                      <span className="badge badge-queued">{statusCounts.queued} queued</span>
                    )}
                    {statusCounts.sending > 0 && (
                      <span className="badge badge-sending">{statusCounts.sending} sending</span>
                    )}
                  </div>
                  <button type="button" className="secondary small" onClick={onToggleExclude}>
                    {excludePriorSent ? "Include all in directory" : "Exclude all from directory"}
                  </button>
                </div>
                <input
                  type="search"
                  placeholder="Filter by name, email, company, or wave…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  style={{ margin: 0 }}
                />
              </div>

              {filtered.length === 0 ? (
                <p className="muted" style={{ textAlign: "center", padding: "18px 0", margin: 0 }}>
                  No prior contacts match “{search}”.
                </p>
              ) : (
                <ul className="prior-drawer-list">
                  {filtered.map(r => {
                    const key = r.contact_key || r.close_lead_id;
                    const checked = isSelected(key, r.close_lead_id);
                    const name = r.recipient_name?.trim() || inferFirstNameFromEmail(r.recipient_email) || "Unnamed contact";
                    return (
                      <li key={r.normalized_email} className={`prior-drawer-item${checked ? " is-selected" : ""}`}>
                        <div className="prior-drawer-item-main">
                          <div className="prior-drawer-item-top">
                            <strong>{name}</strong>
                            <span className={`badge badge-${r.status}`}>{r.status}</span>
                          </div>
                          <div className="prior-drawer-email">{r.recipient_email}</div>
                          <div className="prior-drawer-meta">
                            {r.company_name && <span>{r.company_name}</span>}
                            <span>{formatDateTime(r.sent_at)}</span>
                            <Link href={`/campaigns/${r.campaign_id}`} target="_blank" rel="noreferrer">
                              Wave {r.wave}: {r.campaign_subject} ↗
                            </Link>
                            {r.send_count > 1 && <span className="tag">Sent {r.send_count}×</span>}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={checked ? "secondary small" : "quiet small"}
                          title={
                            checked
                              ? "Remove from this campaign"
                              : excludePriorSent
                                ? "Include in this campaign (switches prior contacts to included)"
                                : "Select for this campaign"
                          }
                          onClick={() => onToggleSelectRecipient(r)}
                        >
                          <Icon name={checked ? "check" : "plus"} size={14} />
                          {checked ? "Selected" : "Include"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
