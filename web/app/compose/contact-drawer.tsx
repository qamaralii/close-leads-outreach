"use client";

import { useEffect, useState } from "react";
import type { ContactDetailPayload } from "../api/contacts/[contactKey]/route";
import { inferFirstNameFromEmail } from "@/lib/preview";
import { Icon } from "../icons";

function formatDate(value: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString("en-GB", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });
}

export function ContactDetailDrawer({
  contactKey,
  isSelected,
  onClose,
  onOpenContact,
  onToggleSelect,
}: {
  contactKey: string | null;
  isSelected: (key: string) => boolean;
  onClose: () => void;
  onOpenContact: (key: string) => void;
  onToggleSelect: (contact: {
    contact_key: string;
    close_lead_id: string;
    contact_name: string | null;
    email: string | null;
    is_unsubscribed: boolean;
  }) => void;
}) {
  const [data, setData] = useState<ContactDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!contactKey) {
      setData(null);
      setError("");
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(`/api/contacts/${encodeURIComponent(contactKey)}`, { signal: controller.signal, cache: "no-store" })
      .then(async res => {
        if (!res.ok) throw Error("Could not load contact details.");
        return (await res.json()) as ContactDetailPayload;
      })
      .then(payload => {
        if (!controller.signal.aborted) setData(payload);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Could not load Close details for this contact.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [contactKey]);

  useEffect(() => {
    if (!contactKey) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [contactKey, onClose]);

  if (!contactKey) return null;

  const contact = data?.contact;
  const lead = data?.lead;
  const selected = contact ? isSelected(contact.contact_key) : false;
  const displayName =
    contact?.contact_name?.trim() || inferFirstNameFromEmail(contact?.email) || "Unnamed contact";

  return (
    <div
      className="drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Close contact details"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="contact-drawer">
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <span className="eyebrow">Close CRM record</span>
            <h2 style={{ margin: "2px 0 0", overflowWrap: "anywhere" }}>
              {loading ? "Loading contact…" : displayName}
            </h2>
            {contact?.contact_title && <p className="muted" style={{ margin: "2px 0 0" }}>{contact.contact_title}</p>}
          </div>
          <button type="button" className="quiet" aria-label="Close details" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="drawer-body">
          {loading ? (
            <div className="empty-state" role="status">
              Loading full Close metadata…
            </div>
          ) : error || !contact || !lead ? (
            <p className="error" role="alert">
              {error || "Contact unavailable."}
            </p>
          ) : (
            <>
              <div className="drawer-actions">
                <button
                  type="button"
                  className={selected ? "secondary small" : "small"}
                  disabled={!contact.email}
                  onClick={() =>
                    onToggleSelect({
                      contact_key: contact.contact_key,
                      close_lead_id: contact.close_lead_id,
                      contact_name: contact.contact_name,
                      email: contact.email,
                      is_unsubscribed: contact.is_unsubscribed,
                    })
                  }
                >
                  <Icon name={selected ? "check" : "plus"} size={14} />
                  {selected ? "Selected for campaign" : "Select for campaign"}
                </button>
                {lead.html_url && (
                  <a className="button secondary small" href={lead.html_url} target="_blank" rel="noreferrer">
                    Open in Close
                    <Icon name="externalLink" size={14} />
                  </a>
                )}
              </div>

              {contact.is_unsubscribed && (
                <div className="warning" role="status">
                  <strong>Marked Unsubscribed in Close</strong>
                  <div>Auto-excluded from campaigns unless manually confirmed.</div>
                </div>
              )}

              <section className="drawer-section">
                <h3>Contact</h3>
                <dl className="drawer-kv">
                  <div>
                    <dt>Email</dt>
                    <dd>
                      {contact.email ? (
                        <>
                          <span>{contact.email}</span>
                          {contact.email_type && <span className="email-type-tag">{contact.email_type}</span>}
                        </>
                      ) : (
                        <span className="muted">No email address</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Role</dt>
                    <dd>{contact.is_primary_contact ? "Primary contact" : "Secondary contact"}</dd>
                  </div>
                  {contact.phones.length > 0 && (
                    <div>
                      <dt>Phones</dt>
                      <dd className="drawer-stack">
                        {contact.phones.map((p, idx) => (
                          <span key={`${p.phone}-${idx}`}>
                            {p.phone} {p.type ? <span className="email-type-tag">{p.type}</span> : null}
                          </span>
                        ))}
                      </dd>
                    </div>
                  )}
                  {contact.urls.length > 0 && (
                    <div>
                      <dt>Links</dt>
                      <dd className="drawer-stack">
                        {contact.urls.map((u, idx) => (
                          <a key={`${u.url}-${idx}`} href={u.url} target="_blank" rel="noreferrer">
                            {u.url.includes("linkedin.com") ? "LinkedIn profile" : u.url}
                          </a>
                        ))}
                      </dd>
                    </div>
                  )}
                </dl>
              </section>

              <section className="drawer-section">
                <h3>Company &amp; Lead</h3>
                <dl className="drawer-kv">
                  <div>
                    <dt>Company</dt>
                    <dd>
                      <strong>{lead.company_name || "—"}</strong>
                      {lead.company_url && (
                        <>
                          {" · "}
                          <a href={lead.company_url} target="_blank" rel="noreferrer">
                            Website
                          </a>
                        </>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>Lead status</dt>
                    <dd>
                      {lead.lead_status ? <span className="tag tag-brand">{lead.lead_status}</span> : "—"}
                    </dd>
                  </div>
                  <div>
                    <dt>Created by</dt>
                    <dd>{lead.created_by_name || "—"}</dd>
                  </div>
                  <div>
                    <dt>Created / Updated</dt>
                    <dd>
                      {formatDate(lead.date_created)} · Updated {formatDate(lead.date_updated)}
                    </dd>
                  </div>
                  {lead.addresses.length > 0 && (
                    <div>
                      <dt>Location</dt>
                      <dd className="drawer-stack">
                        {lead.addresses.map((addr, idx) => (
                          <span key={idx}>{addr.line}</span>
                        ))}
                      </dd>
                    </div>
                  )}
                  {lead.description && (
                    <div>
                      <dt>Description</dt>
                      <dd>{lead.description}</dd>
                    </div>
                  )}
                </dl>
              </section>

              {lead.customFields.length > 0 && (
                <section className="drawer-section">
                  <h3>Lead custom fields</h3>
                  <dl className="drawer-kv">
                    {lead.customFields.map(field => (
                      <div key={field.key}>
                        <dt>{field.key.replace(/_/g, " ")}</dt>
                        <dd>{field.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              <section className="drawer-section">
                <h3>Opportunities ({lead.opportunities.length})</h3>
                {lead.opportunities.length === 0 ? (
                  <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                    No opportunities recorded on this lead in Close.
                  </p>
                ) : (
                  <ul className="drawer-opp-list">
                    {lead.opportunities.map(opp => (
                      <li key={opp.id} className="drawer-opp-card">
                        <div className="drawer-opp-top">
                          <span className={`tag${opp.status_type === "active" ? " tag-brand" : ""}`}>
                            {opp.status_label}
                          </span>
                          {opp.value_formatted && <strong>{opp.value_formatted}</strong>}
                        </div>
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          {[opp.pipeline_name, opp.user_name, opp.contact_name ? `Contact: ${opp.contact_name}` : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                        {opp.note && <p style={{ margin: "6px 0 0", fontSize: 13 }}>{opp.note}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {data.siblings.length > 0 && (
                <section className="drawer-section">
                  <h3>Other contacts at {lead.company_name || "this company"} ({data.siblings.length})</h3>
                  <ul className="drawer-sibling-list">
                    {data.siblings.map(sib => (
                      <li key={sib.contact_key}>
                        <button
                          type="button"
                          className="drawer-sibling-btn"
                          onClick={() => onOpenContact(sib.contact_key)}
                        >
                          <div>
                            <strong>{sib.contact_name?.trim() || inferFirstNameFromEmail(sib.email) || "Unnamed contact"}</strong>
                            {sib.contact_title && <small>{sib.contact_title}</small>}
                            <small>{sib.email || "No email"}</small>
                          </div>
                          {isSelected(sib.contact_key) && <span className="tag tag-brand">Selected</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
