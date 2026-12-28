"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { prepare, editCampaign } from "../actions";
import { CONTACT_PAGE_SIZE, pageRange, type ContactRow, type ContactSort, type InitialDirectory, type SortDirection } from "@/lib/contact-directory";
import type { SyncJob } from "@/lib/lead-sync";
import { DeliveryFields } from "../delivery-fields";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type Attachment, type Delivery } from "@/lib/delivery";
import { SyncControls } from "./sync-controls";
import { HtmlPreview } from "../html-preview";
import { InlineMediaFields } from "../inline-media-fields";
import { Icon } from "../icons";
import {
  analyzeHtmlCompatibility,
  escapeHtml,
  extractBase64Images,
  MAX_HTML_BODY_LENGTH,
  MAX_HTML_IMPORT_BYTES,
  MAX_PLAIN_BODY_LENGTH,
} from "@/lib/html-email";
import { uploadAttachmentBlob } from "@/lib/upload-attachment";
import { inferFirstNameFromEmail } from "@/lib/preview";

type Contact = ContactRow;
type Draft = {
  id: string;
  revision: number;
  requestId: string;
  leadIds: string[];
  subject: string;
  body: string;
  isHtml?: boolean;
  cc?: string[];
  attachmentIds?: string[];
  inlineAttachmentIds?: string[];
  savedContacts?: { contact_key?: string | null; close_lead_id: string; recipient_name: string | null; recipient_email: string }[];
};

function formatSelectedLabel(name: string | null | undefined, email: string | null | undefined, fallback: string) {
  const cleanName = name?.trim() || inferFirstNameFromEmail(email);
  const cleanEmail = email?.trim();
  if (cleanName && cleanEmail) return `${cleanName} (${cleanEmail})`;
  return cleanName || cleanEmail || fallback;
}

export function Composer({
  draft,
  initialDirectory,
  initialSync,
}: {
  draft?: Draft;
  initialDirectory?: InitialDirectory;
  initialSync?: { job: SyncJob | null; lastSuccess: SyncJob | null };
}) {
  const router = useRouter();
  const [step, setStep] = useState<"contacts" | "compose">(draft ? "compose" : "contacts");
  const [contacts, setContacts] = useState<Contact[]>(initialDirectory?.contacts ?? []);
  const [selected, setSelected] = useState<string[]>(draft?.leadIds ?? []);
  const [selectedDetails, setSelectedDetails] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (draft?.savedContacts ?? []).flatMap(c => {
        const label = formatSelectedLabel(c.recipient_name, c.recipient_email, c.contact_key || c.close_lead_id);
        const entries: [string, string][] = [];
        if (c.contact_key) entries.push([c.contact_key, label]);
        entries.push([c.close_lead_id, label]);
        return entries;
      }),
    ),
  );
  const [q, setQ] = useState("");
  const [hasEmailOnly, setHasEmailOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(initialDirectory?.count ?? 0);
  const [summary, setSummary] = useState(initialDirectory?.summary ?? null);
  const [pageJump, setPageJump] = useState("1");
  const [sort, setSort] = useState<ContactSort>("name");
  const [direction, setDirection] = useState<SortDirection>("asc");
  const [loading, setLoading] = useState(!initialDirectory);
  const [contactError, setContactError] = useState("");
  const [retry, setRetry] = useState(0);
  const skipInitialFetch = useRef(Boolean(initialDirectory));
  const lastSearch = useRef("");
  const syncCompleted = useCallback(() => setRetry(value => value + 1), []);

  const [subject, setSubject] = useState(draft?.subject ?? "Hello {{company}}");
  const [body, setBody] = useState(draft?.body ?? "Hi {{first_name}},\n\n");
  const [isHtml, setIsHtml] = useState(Boolean(draft?.isHtml));
  const [htmlPane, setHtmlPane] = useState<"split" | "code" | "preview">("split");
  const [inlineAttachmentIds, setInlineAttachmentIds] = useState<string[]>(draft?.inlineAttachmentIds ?? []);
  const [inlineFiles, setInlineFiles] = useState<Attachment[]>([]);
  const [inlineBusy, setInlineBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [importError, setImportError] = useState("");
  const [delivery, setDelivery] = useState<Delivery>({ cc: draft?.cc ?? [], attachmentIds: draft?.attachmentIds ?? [] });
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRequestId(crypto.randomUUID());
  }, []);

  useEffect(() => {
    if (skipInitialFetch.current) {
      skipInitialFetch.current = false;
      return;
    }
    const searchChanged = lastSearch.current !== q;
    lastSearch.current = q;
    const controller = new AbortController();
    setLoading(true);
    setContactError("");
    const needSummary = !summary || retry > 0;
    const run = async () => {
      try {
        const params = new URLSearchParams({
          q,
          page: String(page),
          sort,
          direction,
          summary: needSummary ? "1" : "0",
          ...(hasEmailOnly ? { hasEmail: "1" } : {}),
        });
        const response = await fetch(`/api/contacts?${params}`, { signal: controller.signal });
        if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setContacts(data.contacts);
          setCount(data.count);
          if (data.summary) setSummary(data.summary);
          const maxPage = Math.max(0, Math.ceil(data.count / CONTACT_PAGE_SIZE) - 1);
          if (page > maxPage) setPage(maxPage);
          setSelectedDetails(current => {
            const next = { ...current };
            for (const contact of data.contacts as Contact[]) {
              const key = contact.contact_key || contact.close_lead_id;
              if (Object.hasOwn(next, key)) next[key] = formatSelectedLabel(contact.contact_name, contact.email, key);
            }
            return next;
          });
        }
      } catch {
        if (!controller.signal.aborted) setContactError("Could not load contacts. Try again or sign in again.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    const timer = searchChanged ? setTimeout(() => { void run(); }, 250) : null;
    if (!timer) void run();
    return () => {
      if (timer) clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, hasEmailOnly, page, sort, direction, retry]);

  useEffect(() => {
    setPageJump(String(page + 1));
  }, [page]);

  const totalPages = Math.max(1, Math.ceil(count / CONTACT_PAGE_SIZE));
  const pages = useMemo(() => pageRange(page, totalPages), [page, totalPages]);

  function goToPage(target: number) {
    setPage(Math.max(0, Math.min(totalPages - 1, target)));
  }

  function edited() {
    setRequestId(crypto.randomUUID());
  }

  function switchMode(nextHtml: boolean) {
    if (nextHtml === isHtml) return;
    setIsHtml(nextHtml);
    setHtmlPane("split");
    setImportError("");
    setImportStatus("");
    if (!nextHtml) setInlineAttachmentIds([]);
    edited();
  }

  function insertAtCursor(snippet: string) {
    if (htmlPane === "preview") setHtmlPane("split");
    const el = textareaRef.current;
    if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
      const start = el.selectionStart, end = el.selectionEnd;
      const next = body.slice(0, start) + snippet + body.slice(end);
      setBody(next);
      edited();
      requestAnimationFrame(() => {
        el.focus();
        const cursor = start + snippet.length;
        el.setSelectionRange(cursor, cursor);
      });
    } else {
      setBody(current => (current ? `${current}\n${snippet}` : snippet));
      edited();
    }
  }

  async function importSourceFile(file: File | undefined) {
    if (!file) return;
    setImportError("");
    setImportStatus("");
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!["html", "htm", "svg"].includes(ext)) {
      setImportError("Import accepts .html, .htm, or .svg files.");
      return;
    }
    if (ext === "svg" && file.size > MAX_HTML_BODY_LENGTH) {
      setImportError(`Inline SVG exceeds ${MAX_HTML_BODY_LENGTH.toLocaleString()} characters. Upload large SVGs under Embedded visuals (CID) below.`);
      return;
    }
    if (file.size > MAX_HTML_IMPORT_BYTES) {
      setImportError("File exceeds the 25 MB import limit.");
      return;
    }
    setImporting(true);
    try {
      const text = await file.text();
      if (!text.trim()) {
        setImportError("Imported file is empty.");
        return;
      }
      if (ext === "svg") {
        insertAtCursor(text.trim());
        setImportStatus(`Inserted ${file.name} into the HTML editor.`);
        return;
      }
      const { html: extractedHtml, images } = extractBase64Images(
        text,
        () => crypto.randomUUID(),
        inlineFiles.map(f => f.name),
      );
      if (extractedHtml.length > MAX_HTML_BODY_LENGTH) {
        setImportError(`HTML markup still exceeds ${MAX_HTML_BODY_LENGTH.toLocaleString()} characters after extracting embedded images.`);
        return;
      }
      if (images.length > 0) {
        const existingInlineBytes = inlineFiles.reduce((sum, f) => sum + f.size_bytes, 0);
        const extractedBytes = images.reduce((sum, img) => sum + img.bytes.byteLength, 0);
        if (inlineAttachmentIds.length + delivery.attachmentIds.length + images.length > MAX_ATTACHMENTS) {
          setImportError(`Found ${images.length} embedded images, which exceeds the 20-file limit per email.`);
          return;
        }
        if (existingInlineBytes + extractedBytes > MAX_ATTACHMENT_BYTES) {
          setImportError("Extracted embedded images exceed the 25 MB combined limit per email.");
          return;
        }
        const uploadedIds: string[] = [];
        for (let i = 0; i < images.length; i++) {
          const img = images[i];
          setImportStatus(`Extracting embedded visuals (${i + 1} of ${images.length})…`);
          const uploaded = await uploadAttachmentBlob(img.id, img.name, img.contentType, img.bytes);
          uploadedIds.push(uploaded.id);
        }
        setInlineAttachmentIds(current => [...current, ...uploadedIds]);
        setBody(extractedHtml);
        edited();
        setImportStatus(
          `Imported ${file.name} and moved ${uploadedIds.length} embedded ${uploadedIds.length === 1 ? "image" : "images"} to inline visuals (CID) for Outlook & Gmail compatibility.`,
        );
      } else {
        setBody(extractedHtml);
        edited();
        setImportStatus(`Imported ${file.name}.`);
      }
    } catch (err) {
      setImportStatus("");
      setImportError(err instanceof Error ? err.message : "Could not import the selected file.");
    } finally {
      setImporting(false);
    }
  }

  const samplePreviewHtml = useMemo(() => {
    if (!isHtml) return "";
    const firstSelected = contacts.find(
      c => selected.includes(c.contact_key || c.close_lead_id) || selected.includes(c.close_lead_id),
    );
    const sampleFirst =
      firstSelected?.contact_name?.trim().split(/\s+/)[0] ||
      inferFirstNameFromEmail(firstSelected?.email) ||
      "Alex";
    const sampleCompany = firstSelected?.company_name?.trim() || "Acme Corp";
    return body.replace(/(?<!\{)\{\{\s*(first_name|company)\s*\}\}(?!\})/g, (_, key: string) =>
      escapeHtml(key === "first_name" ? sampleFirst : sampleCompany),
    );
  }, [isHtml, body, contacts, selected]);

  const htmlWarnings = useMemo(
    () => (isHtml ? analyzeHtmlCompatibility(body, inlineFiles) : []),
    [isHtml, body, inlineFiles],
  );

  const maxBodyLength = isHtml ? MAX_HTML_BODY_LENGTH : MAX_PLAIN_BODY_LENGTH;
  const switchingFormat = Boolean(draft && Boolean(draft.isHtml) !== isHtml);

  async function save() {
    setPending(true);
    setError("");
    try {
      const input = {
        requestId: draft?.requestId ?? requestId,
        leadIds: selected,
        subject,
        body,
        isHtml,
        cc: delivery.cc,
        attachmentIds: delivery.attachmentIds,
        inlineAttachmentIds: isHtml ? inlineAttachmentIds : [],
      };
      const result = draft
        ? await editCampaign({ campaignId: draft.id, revision: draft.revision, editId: requestId }, input)
        : await prepare(input);
      if (result.campaignId) router.push(`/campaigns/${result.campaignId}`);
      else setError(result.error ?? "Preview failed.");
    } catch {
      setError("Response lost. Retry unchanged input to reuse the same request ID.");
    } finally {
      setPending(false);
    }
  }

  const deliveryBadgeText = [
    delivery.cc.length ? `${delivery.cc.length} CC` : null,
    delivery.attachmentIds.length ? `${delivery.attachmentIds.length} ${delivery.attachmentIds.length === 1 ? "file" : "files"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      {/* 2-Step Workspace Stepper */}
      <div className="stepper" role="tablist" aria-label="Campaign steps">
        <button
          type="button"
          role="tab"
          aria-selected={step === "contacts"}
          className={`step-tab${step === "contacts" ? " active" : selected.length > 0 ? " done" : ""}`}
          onClick={() => setStep("contacts")}
        >
          <span className="step-num">{selected.length > 0 && step !== "contacts" ? "✓" : "1"}</span>
          <span>Select contacts</span>
          <span className={`tag${selected.length > 0 ? " tag-brand" : ""}`}>{selected.length} selected</span>
        </button>
        <span className="step-divider" aria-hidden="true">→</span>
        <button
          type="button"
          role="tab"
          aria-selected={step === "compose"}
          className={`step-tab${step === "compose" ? " active" : ""}`}
          onClick={() => setStep("compose")}
        >
          <span className="step-num">2</span>
          <span>Compose &amp; preview</span>
          <span className="tag">{isHtml ? "HTML" : "Plain text"}</span>
        </button>
        <div className="step-meta">
          {step === "contacts" ? (
            <button
              type="button"
              className="small"
              disabled={pending || !selected.length}
              onClick={() => setStep("compose")}
            >
              Continue to compose
              <Icon name="arrowRight" size={15} />
            </button>
          ) : (
            <button type="button" className="secondary small" onClick={() => setStep("contacts")}>
              <Icon name="users" size={14} />
              Edit contacts ({selected.length})
            </button>
          )}
        </div>
      </div>

      {/* STEP 1: Full-Width Contact Directory */}
      {step === "contacts" && (
        <>
          <section className="card flush" aria-label="Select contacts">
            <SyncControls
              onCompleted={syncCompleted}
              initialSync={initialSync}
              summary={summary}
              matchingCount={count}
              filtered={Boolean(q.trim() || hasEmailOnly)}
            />

            <div className="contact-toolbar">
              <label className="search-field">
                Search contacts
                <input
                  type="search"
                  placeholder="Search by name, company, or email"
                  value={q}
                  onChange={e => {
                    setQ(e.target.value);
                    setPage(0);
                  }}
                />
              </label>
              <label className={`filter-toggle${hasEmailOnly ? " active" : ""}`}>
                <input
                  type="checkbox"
                  checked={hasEmailOnly}
                  onChange={e => {
                    setHasEmailOnly(e.target.checked);
                    setPage(0);
                  }}
                />
                <span>Has email only</span>
              </label>
              <label className="sort-field">
                Sort by
                <select
                  value={sort}
                  onChange={e => {
                    const next = e.target.value as ContactSort;
                    setSort(next);
                    setDirection(next === "created" ? "desc" : "asc");
                    setPage(0);
                  }}
                >
                  <option value="name">Name</option>
                  <option value="company">Company</option>
                  <option value="created">Created in Close</option>
                </select>
              </label>
              <label className="order-field">
                Order
                <select
                  value={direction}
                  onChange={e => {
                    setDirection(e.target.value as SortDirection);
                    setPage(0);
                  }}
                >
                  <option value="asc">{sort === "created" ? "Oldest first" : "A–Z"}</option>
                  <option value="desc">{sort === "created" ? "Newest first" : "Z–A"}</option>
                </select>
              </label>
            </div>

            {selected.length > 0 && (
              <details className="selected-drawer">
                <summary>
                  Review selected contacts ({selected.length} of 1,000 max)
                </summary>
                <div className="selected-chips">
                  {selected.map(id => {
                    const match = contacts.find(c => (c.contact_key || c.close_lead_id) === id || c.close_lead_id === id);
                    const name = selectedDetails[id] || (match ? formatSelectedLabel(match.contact_name, match.email, id) : id);
                    return (
                      <span className="selected-chip" key={id}>
                        <span>{name}</span>
                        <button
                          type="button"
                          className="quiet"
                          disabled={pending}
                          aria-label={`Remove ${name}`}
                          onClick={() => {
                            setSelected(selected.filter(value => value !== id));
                            setSelectedDetails(current => {
                              const next = { ...current };
                              delete next[id];
                              return next;
                            });
                            edited();
                          }}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              </details>
            )}

            <div className="contact-table" tabIndex={0} role="region" aria-label="Contact directory" aria-busy={loading}>
              {loading ? (
                <div className="empty-state" role="status">
                  Loading contacts…
                </div>
              ) : contactError ? (
                <div className="empty-state">
                  <p className="error" role="alert">
                    {contactError}
                  </p>
                  <button type="button" className="secondary" onClick={() => setRetry(retry + 1)}>
                    Try again
                  </button>
                </div>
              ) : !contacts.length ? (
                <div className="empty-state">
                  <h2>{q || hasEmailOnly ? "No matching contacts" : "No contacts to show"}</h2>
                  <p>{q || hasEmailOnly ? "Try clearing your search or email filter." : "Click Sync from Close above to import your contacts."}</p>
                  {(q || hasEmailOnly) && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        setQ("");
                        setHasEmailOnly(false);
                        setPage(0);
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>
                        <span aria-label="Select">✓</span>
                      </th>
                      <th>Contact</th>
                      <th>Email</th>
                      <th>Company</th>
                      <th title="Close lead creation date">Created in Close (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contacts.map(c => {
                      const rowKey = c.contact_key || c.close_lead_id;
                      const legacySelected = c.is_primary_contact && selected.includes(c.close_lead_id);
                      const checked = selected.includes(rowKey) || legacySelected;
                      const canSelect = Boolean(c.email) && (checked || selected.length < 1000);
                      const toggle = (nextChecked: boolean) => {
                        if (nextChecked) {
                          setSelected([...selected, rowKey]);
                          setSelectedDetails(current => ({
                            ...current,
                            [rowKey]: formatSelectedLabel(c.contact_name, c.email, rowKey),
                          }));
                        } else {
                          setSelected(selected.filter(id => id !== rowKey && !(legacySelected && id === c.close_lead_id)));
                          setSelectedDetails(current => {
                            const next = { ...current };
                            delete next[rowKey];
                            return next;
                          });
                        }
                        edited();
                      };
                      const inferredName = !c.contact_name?.trim() ? inferFirstNameFromEmail(c.email) : null;
                      return (
                        <tr
                          key={rowKey}
                          className={checked ? "selected" : !c.email ? "row-disabled" : undefined}
                        >
                          <td>
                            <input
                              aria-label={`Select ${formatSelectedLabel(c.contact_name, c.email, rowKey)}`}
                              title={!c.email ? "A valid email address is required" : undefined}
                              type="checkbox"
                              checked={checked}
                              disabled={pending || !canSelect}
                              onChange={e => toggle(e.target.checked)}
                            />
                          </td>
                          <td>
                            <span className="contact-name">
                              {c.contact_name?.trim() || inferredName || "Unnamed contact"}
                              {inferredName && (
                                <>
                                  {" "}
                                  <span className="email-type-tag" title="First name inferred from email address for personalization">
                                    From email
                                  </span>
                                </>
                              )}
                            </span>
                            {c.contact_title && <small>{c.contact_title}</small>}
                          </td>
                          <td>
                            <span className="contact-email">
                              <span>{c.email || "No email address"}</span>
                              {c.email && c.email_type && <span className="email-type-tag">{c.email_type}</span>}
                            </span>
                          </td>
                          <td className="contact-company">{c.company_name || "—"}</td>
                          <td className="contact-date">
                            {c.close_created_at ? (
                              <time dateTime={c.close_created_at} title={new Date(c.close_created_at).toISOString()}>
                                {new Date(c.close_created_at).toLocaleDateString("en-GB", {
                                  timeZone: "UTC",
                                  year: "numeric",
                                  month: "short",
                                  day: "numeric",
                                })}
                              </time>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="pagination">
              <span>
                {loading
                  ? "Updating contacts…"
                  : contactError
                    ? "Contacts unavailable"
                    : `Showing ${count.toLocaleString()} contacts · Page ${page + 1} of ${totalPages}`}
              </span>
              <div className="pagination-controls">
                <nav className="pagination-pages" aria-label="Contact directory pages">
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading || page === 0}
                    onClick={() => goToPage(page - 1)}
                  >
                    Previous
                  </button>
                  {pages.map((entry, idx) =>
                    entry === "ellipsis" ? (
                      <span key={`e-${idx}`} className="page-ellipsis" aria-hidden="true">
                        …
                      </span>
                    ) : (
                      <button
                        key={entry}
                        type="button"
                        className={entry === page ? "page-current" : "secondary"}
                        aria-current={entry === page ? "page" : undefined}
                        aria-label={`Page ${entry + 1}`}
                        disabled={loading || !!contactError || entry === page}
                        onClick={() => goToPage(entry)}
                      >
                        {entry + 1}
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading || !!contactError || page + 1 >= totalPages}
                    onClick={() => goToPage(page + 1)}
                  >
                    Next
                  </button>
                </nav>
                {totalPages > 1 && (
                  <form
                    className="page-jump"
                    onSubmit={e => {
                      e.preventDefault();
                      const parsed = Number.parseInt(pageJump, 10);
                      if (Number.isFinite(parsed)) goToPage(parsed - 1);
                      else setPageJump(String(page + 1));
                    }}
                  >
                    <label>
                      <span>Go to</span>
                      <input
                        type="number"
                        min={1}
                        max={totalPages}
                        inputMode="numeric"
                        aria-label="Jump to page number"
                        disabled={loading || !!contactError}
                        value={pageJump}
                        onChange={e => setPageJump(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="secondary" disabled={loading || !!contactError}>
                      Go
                    </button>
                  </form>
                )}
              </div>
            </div>
          </section>

          <div className="sticky-action-bar">
            <div>
              <strong>
                {selected.length
                  ? `${selected.length} ${selected.length === 1 ? "contact" : "contacts"} selected`
                  : "Select at least one contact with an email address"}
              </strong>
              <div>
                <small>Up to 1,000 contacts per campaign · Personalize each message on the next step</small>
              </div>
            </div>
            <div className="row">
              {selected.length > 0 && (
                <button
                  type="button"
                  className="quiet"
                  disabled={pending}
                  onClick={() => {
                    setSelected([]);
                    setSelectedDetails({});
                    edited();
                  }}
                >
                  Clear all
                </button>
              )}
              <button type="button" disabled={pending || !selected.length} onClick={() => setStep("compose")}>
                Continue to compose
                <Icon name="arrowRight" size={16} />
              </button>
            </div>
          </div>
        </>
      )}

      {/* STEP 2: Full-Width Compose & Live Preview */}
      {step === "compose" && (
        <>
          <div className="compose-summary-strip">
            <div className="row">
              <span className="ic">
                <Icon name="users" size={18} />
              </span>
              <div>
                <strong>
                  {selected.length} {selected.length === 1 ? "contact" : "contacts"} selected
                </strong>
                <div className="muted">
                  {selected.length
                    ? "Each selected email receives its own personalized message."
                    : "Select at least one contact before creating a saved preview."}
                </div>
              </div>
            </div>
            <button type="button" className="secondary small" onClick={() => setStep("contacts")}>
              <Icon name="arrowLeft" size={14} />
              Change contacts
            </button>
          </div>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>Message content</h2>
                <p>Personalize with <code>{"{{first_name}}"}</code> and <code>{"{{company}}"}</code>. You’ll review every rendered email next.</p>
              </div>
              <div className="segmented" role="group" aria-label="Message format">
                <button
                  type="button"
                  className={!isHtml ? "segmented-active" : "quiet"}
                  disabled={pending}
                  onClick={() => switchMode(false)}
                >
                  Plain text
                </button>
                <button
                  type="button"
                  className={isHtml ? "segmented-active" : "quiet"}
                  disabled={pending}
                  onClick={() => switchMode(true)}
                >
                  HTML &amp; visuals
                </button>
              </div>
            </div>

            <label>
              Subject <span className="input-count">{subject.length}/998</span>
              <input
                maxLength={998}
                disabled={pending}
                value={subject}
                onChange={e => {
                  setSubject(e.target.value);
                  edited();
                }}
              />
            </label>

            {isHtml ? (
              <>
                <div className="html-toolbar">
                  <div className="segmented" role="group" aria-label="HTML editor layout">
                    <button
                      type="button"
                      className={htmlPane === "split" ? "segmented-active" : "quiet"}
                      onClick={() => setHtmlPane("split")}
                    >
                      Split view
                    </button>
                    <button
                      type="button"
                      className={htmlPane === "code" ? "segmented-active" : "quiet"}
                      onClick={() => setHtmlPane("code")}
                    >
                      <Icon name="code" size={14} />
                      HTML code
                    </button>
                    <button
                      type="button"
                      className={htmlPane === "preview" ? "segmented-active" : "quiet"}
                      onClick={() => setHtmlPane("preview")}
                    >
                      <Icon name="eye" size={14} />
                      Preview only
                    </button>
                  </div>
                  <div className="row">
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".html,.htm,.svg"
                      className="visually-hidden"
                      onChange={e => {
                        void importSourceFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      className="secondary small"
                      disabled={pending || importing}
                      onClick={() => importInputRef.current?.click()}
                    >
                      <Icon name="upload" size={14} />
                      {importing ? "Importing…" : "Import .html / .svg"}
                    </button>
                  </div>
                </div>

                {importStatus && (
                  <p className="notice notice-success" role="status">
                    {importStatus}
                  </p>
                )}
                {importError && (
                  <p className="error" role="alert">
                    {importError}
                  </p>
                )}

                <div className={`compose-split view-${htmlPane}`}>
                  {htmlPane !== "preview" && (
                    <div>
                      <label style={{ marginBottom: 4 }}>
                        HTML source{" "}
                        <span className="input-count">
                          {body.length.toLocaleString()}/{maxBodyLength.toLocaleString()}
                        </span>
                        <textarea
                          ref={textareaRef}
                          className="code-editor"
                          maxLength={maxBodyLength}
                          disabled={pending}
                          value={body}
                          onChange={e => {
                            setBody(e.target.value);
                            edited();
                          }}
                        />
                      </label>
                      <p className="field-help">
                        Placeholders are HTML-escaped automatically. Embedded base64 images are auto-extracted to CID on import.
                      </p>
                    </div>
                  )}
                  {htmlPane !== "code" && (
                    <div>
                      <HtmlPreview html={samplePreviewHtml} inlineFiles={inlineFiles} title="Live HTML email preview" />
                      <p className="field-help">
                        Sample values shown for <code>{"{{first_name}}"}</code> and <code>{"{{company}}"}</code>.
                      </p>
                    </div>
                  )}
                </div>

                {htmlWarnings.length > 0 && (
                  <div className="warning" role="status">
                    <strong>Email client compatibility notes</strong>
                    <ul>
                      {htmlWarnings.map(w => (
                        <li key={w.code}>{w.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <>
                <label>
                  Message{" "}
                  <span className="input-count">
                    {body.length.toLocaleString()}/{maxBodyLength.toLocaleString()}
                  </span>
                  <textarea
                    ref={textareaRef}
                    className="plain-editor"
                    maxLength={maxBodyLength}
                    disabled={pending}
                    value={body}
                    onChange={e => {
                      setBody(e.target.value);
                      edited();
                    }}
                  />
                </label>
                <p className="field-help">
                  Sent as clean plain text via Microsoft Outlook. Line breaks are preserved exactly.
                </p>
              </>
            )}
          </section>

          {isHtml && (
            <details className="disclosure" open={inlineAttachmentIds.length > 0}>
              <summary>
                <span className="disclosure-title">
                  <Icon name="image" size={16} />
                  <span>Embedded visuals (CID)</span>
                </span>
                <span className={`tag${inlineAttachmentIds.length > 0 ? " tag-brand" : ""}`}>
                  {inlineAttachmentIds.length > 0
                    ? `${inlineAttachmentIds.length} ${inlineAttachmentIds.length === 1 ? "visual" : "visuals"}`
                    : "GIF, PNG, JPEG, WebP, SVG"}
                </span>
              </summary>
              <div className="disclosure-body">
                <InlineMediaFields
                  ids={inlineAttachmentIds}
                  onChange={next => {
                    setInlineAttachmentIds(next);
                    edited();
                  }}
                  onInsert={insertAtCursor}
                  onFilesChange={setInlineFiles}
                  otherFileCount={delivery.attachmentIds.length}
                  otherFileBytes={0}
                  disabled={pending}
                  onBusy={setInlineBusy}
                />
              </div>
            </details>
          )}

          <details className="disclosure" open={delivery.cc.length > 0 || delivery.attachmentIds.length > 0}>
            <summary>
              <span className="disclosure-title">
                <Icon name="paperclip" size={16} />
                <span>CC &amp; file attachments</span>
              </span>
              <span className={`tag${deliveryBadgeText ? " tag-brand" : ""}`}>
                {deliveryBadgeText || "Optional defaults"}
              </span>
            </summary>
            <div className="disclosure-body">
              <p className="field-help" style={{ marginTop: 0, marginBottom: 14 }}>
                Applied to every personalized email. You can override CC or attachments per recipient on the review page.
              </p>
              <DeliveryFields
                value={delivery}
                onChange={value => {
                  setDelivery(value);
                  edited();
                }}
                disabled={pending}
                onBusy={setDeliveryBusy}
              />
              {delivery.cc.length > 0 && (
                <p className="notice">Each CC address will receive a separate copy for every selected contact.</p>
              )}
            </div>
          </details>

          {draft && (
            <p className="field-help" style={{ marginBottom: 12 }}>
              {switchingFormat
                ? "Switching between Plain text and HTML will reset customized recipient messages to the updated template."
                : "Customized messages are preserved for retained recipients with the same email address."}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          <div className="sticky-action-bar">
            <div>
              <strong>{draft ? "Save draft changes" : "Ready to review"}</strong>
              <div>
                <small>Saves a reviewed draft. Nothing is sent until you confirm on the next screen.</small>
              </div>
            </div>
            <div className="row">
              <button type="button" className="secondary" disabled={pending || deliveryBusy || inlineBusy || importing} onClick={() => setStep("contacts")}>
                <Icon name="arrowLeft" size={15} />
                Back to contacts
              </button>
              {draft && (
                <button
                  type="button"
                  className="quiet"
                  disabled={pending || deliveryBusy || inlineBusy || importing}
                  onClick={() => router.push(`/campaigns/${draft.id}`)}
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                disabled={
                  pending ||
                  deliveryBusy ||
                  inlineBusy ||
                  importing ||
                  !selected.length ||
                  !requestId ||
                  !subject.trim() ||
                  !body.trim()
                }
                onClick={save}
              >
                {pending ? "Saving preview…" : draft ? "Save changes & review" : "Create saved preview"}
                <Icon name="arrowRight" size={16} />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
