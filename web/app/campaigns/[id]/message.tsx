"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { editMessage } from "../../actions";
import { RecipientDeliveryEditor } from "./delivery-editor";
import { HtmlPreview } from "../../html-preview";
import { Icon } from "../../icons";
import { effectiveDelivery, formatFileSize, type Attachment, type Delivery } from "@/lib/delivery";
import { analyzeHtmlCompatibility, buildInlineImgTag, MAX_HTML_BODY_LENGTH, MAX_PLAIN_BODY_LENGTH } from "@/lib/html-email";

const ReviewContext = createContext<{ editing: string | null; setEditing: (id: string | null) => void }>({
  editing: null,
  setEditing: () => {},
});

export function ReviewProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState<string | null>(null);
  return <ReviewContext.Provider value={{ editing, setEditing }}>{children}</ReviewContext.Provider>;
}

export function useReview() {
  return useContext(ReviewContext);
}

export type RecipientRecord = {
  id: string;
  recipient_email: string;
  rendered_subject: string;
  rendered_body: string;
  status: string;
  error: string | null;
  customized: boolean;
  cc_override?: string[] | null;
  attachment_ids_override?: string[] | null;
};

export function RecipientWorkbench({
  recipients,
  campaignId,
  revision,
  draft,
  isHtml,
  defaults,
  files,
  inlineFiles,
  page,
  totalPages,
  totalRecipients,
}: {
  recipients: RecipientRecord[];
  campaignId: string;
  revision: number;
  draft: boolean;
  isHtml: boolean;
  defaults: Delivery;
  files: Attachment[];
  inlineFiles: Attachment[];
  page: number;
  totalPages: number;
  totalRecipients: number;
}) {
  const { editing, setEditing } = useReview();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [selectedId, setSelectedId] = useState(recipients[0]?.id ?? "");

  const statuses = useMemo(() => [...new Set(recipients.map(r => r.status))], [recipients]);
  const hasCustomized = useMemo(() => recipients.some(r => r.customized), [recipients]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return recipients.filter(r => {
      if (statusFilter === "customized" && !r.customized) return false;
      if (statusFilter !== "all" && statusFilter !== "customized" && r.status !== statusFilter) return false;
      if (q && !r.recipient_email.toLowerCase().includes(q) && !r.rendered_subject.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [recipients, query, statusFilter]);

  useEffect(() => {
    if (!filtered.length) return;
    if (!filtered.some(r => r.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  const activeIndex = filtered.findIndex(r => r.id === selectedId);
  const active = (activeIndex >= 0 ? filtered[activeIndex] : filtered[0]) ?? null;

  function selectRecipient(id: string) {
    if (editing && editing !== id) setEditing(null);
    setSelectedId(id);
  }

  return (
    <div className="review-workbench">
      {/* Left Sticky Recipient Rail */}
      <aside className="recipient-rail" aria-label="Recipients">
        <div className="rail-head">
          <div className="rail-head-top">
            <h2>Recipients</h2>
            <span className="tag">
              {filtered.length}
              {filtered.length !== recipients.length ? ` / ${recipients.length}` : ""}
            </span>
          </div>
          <input
            type="search"
            className="rail-search"
            placeholder="Filter recipients…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {(statuses.length > 1 || hasCustomized) && (
            <div className="rail-filters" role="group" aria-label="Filter by status">
              <button
                type="button"
                className={`rail-filter-chip${statusFilter === "all" ? " active" : ""}`}
                onClick={() => setStatusFilter("all")}
              >
                All
              </button>
              {statuses.map(st => (
                <button
                  key={st}
                  type="button"
                  className={`rail-filter-chip${statusFilter === st ? " active" : ""}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {st}
                </button>
              ))}
              {hasCustomized && (
                <button
                  type="button"
                  className={`rail-filter-chip${statusFilter === "customized" ? " active" : ""}`}
                  onClick={() => setStatusFilter("customized")}
                >
                  Customized
                </button>
              )}
            </div>
          )}
        </div>

        {filtered.length === 0 ? (
          <div className="empty-state" style={{ padding: "28px 16px" }}>
            <p className="muted" style={{ margin: 0 }}>
              No recipients match your filter.
            </p>
          </div>
        ) : (
          <ul className="rail-list">
            {filtered.map(r => (
              <li key={r.id}>
                <button
                  type="button"
                  className={`rail-item${active?.id === r.id ? " active" : ""}`}
                  aria-current={active?.id === r.id ? "true" : undefined}
                  onClick={() => selectRecipient(r.id)}
                >
                  <span className="rail-item-email">{r.recipient_email}</span>
                  <span className="rail-item-subject">{r.rendered_subject}</span>
                  <span className="rail-item-foot">
                    <span className={`badge badge-${r.status}`}>{r.status}</span>
                    {r.customized && <span className="tag tag-brand">Customized</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="rail-foot">
          <button
            type="button"
            className="secondary small"
            disabled={activeIndex <= 0}
            onClick={() => activeIndex > 0 && selectRecipient(filtered[activeIndex - 1].id)}
            aria-label="Previous recipient"
          >
            <Icon name="chevronLeft" size={14} />
          </button>
          <span>
            {filtered.length > 0 ? `${activeIndex + 1} of ${filtered.length}` : "0"}
            {totalPages > 1 ? ` · Pg ${page + 1}/${totalPages}` : ""}
          </span>
          <button
            type="button"
            className="secondary small"
            disabled={activeIndex < 0 || activeIndex >= filtered.length - 1}
            onClick={() => activeIndex < filtered.length - 1 && selectRecipient(filtered[activeIndex + 1].id)}
            aria-label="Next recipient"
          >
            <Icon name="chevronRight" size={14} />
          </button>
        </div>

        {totalPages > 1 && (
          <div className="rail-foot" style={{ borderTop: "1px solid var(--border)" }}>
            {page > 0 ? (
              <Link className="button secondary small" href={`?page=${page - 1}`}>
                Prev page
              </Link>
            ) : (
              <span className="button secondary small disabled" aria-disabled="true">
                Prev page
              </span>
            )}
            <small>{totalRecipients.toLocaleString()} total</small>
            {page + 1 < totalPages ? (
              <Link className="button secondary small" href={`?page=${page + 1}`}>
                Next page
              </Link>
            ) : (
              <span className="button secondary small disabled" aria-disabled="true">
                Next page
              </span>
            )}
          </div>
        )}
      </aside>

      {/* Right Full-Height Email Stage */}
      {active ? (
        <RecipientStage
          key={`${active.id}:${revision}`}
          recipient={active}
          campaignId={campaignId}
          revision={revision}
          draft={draft}
          isHtml={isHtml}
          defaults={defaults}
          files={files}
          inlineFiles={inlineFiles}
        />
      ) : (
        <section className="email-stage">
          <div className="empty-state">
            <h2>Select a recipient</h2>
            <p>Choose a recipient on the left to inspect their personalized email.</p>
          </div>
        </section>
      )}
    </div>
  );
}

function RecipientStage({
  recipient: r,
  campaignId,
  revision,
  draft,
  isHtml,
  defaults,
  files,
  inlineFiles,
}: {
  recipient: RecipientRecord;
  campaignId: string;
  revision: number;
  draft: boolean;
  isHtml: boolean;
  defaults: Delivery;
  files: Attachment[];
  inlineFiles: Attachment[];
}) {
  const router = useRouter();
  const { editing, setEditing } = useReview();
  const [subject, setSubject] = useState(r.rendered_subject);
  const [body, setBody] = useState(r.rendered_body);
  const [editPane, setEditPane] = useState<"split" | "code" | "preview">("split");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [editId, setEditId] = useState("");
  const [resetId, setResetId] = useState("");
  const [resetting, setResetting] = useState(false);

  const deliveryEditorId = `delivery:${r.id}`;
  const editingMessage = editing === r.id && !resetting;
  const editingDelivery = editing === deliveryEditorId;
  const maxBodyLength = isHtml ? MAX_HTML_BODY_LENGTH : MAX_PLAIN_BODY_LENGTH;
  const actual = effectiveDelivery(defaults, r.cc_override ?? null, r.attachment_ids_override ?? null, r.recipient_email);

  const warnings = useMemo(
    () => (isHtml ? analyzeHtmlCompatibility(editingMessage ? body : r.rendered_body, inlineFiles) : []),
    [isHtml, editingMessage, body, r.rendered_body, inlineFiles],
  );

  async function save(reset: boolean) {
    const token = (reset ? resetId : editId) || crypto.randomUUID();
    if (reset) {
      setResetId(token);
      setResetting(true);
      setEditing(r.id);
    } else {
      setEditId(token);
    }
    setPending(true);
    setError("");
    try {
      const result = await editMessage({
        campaignId,
        revision,
        recipientId: r.id,
        editId: token,
        reset,
        subject,
        body,
      });
      if (result.error) setError(result.error);
      else {
        setEditing(null);
        router.refresh();
      }
    } catch {
      setError("Response lost. Retry unchanged input or refresh to check the saved message.");
    } finally {
      setPending(false);
      if (reset) {
        setResetting(false);
        setEditing(null);
      }
    }
  }

  return (
    <article className="email-stage">
      {/* Email Envelope Header */}
      <div className="email-envelope">
        <div className="email-envelope-top">
          <div>
            <h2>{r.rendered_subject}</h2>
          </div>
          <div className="row">
            {r.customized && <span className="badge badge-customized">Customized</span>}
            <span className={`badge badge-${r.status}`}>{r.status}</span>
          </div>
        </div>

        <dl className="envelope-grid">
          <dt>To</dt>
          <dd>
            <strong>{r.recipient_email}</strong>
          </dd>

          <dt>CC</dt>
          <dd>
            <span>{actual.cc.join(", ") || "None"}</span>
            <span className="tag">{r.cc_override === null || r.cc_override === undefined ? "Default" : "Custom"}</span>
          </dd>

          <dt>Attachments</dt>
          <dd>
            {actual.attachmentIds.length ? (
              actual.attachmentIds.map(id => {
                const file = files.find(f => f.id === id);
                return (
                  <a key={id} className="tag" href={`/api/attachments/${id}`} target="_blank" rel="noreferrer">
                    <Icon name="paperclip" size={12} />
                    {file?.name || "Unavailable"}
                    {file ? ` · ${formatFileSize(file.size_bytes)}` : ""}
                  </a>
                );
              })
            ) : (
              <span className="muted">None</span>
            )}
            <span className="tag">
              {r.attachment_ids_override === null || r.attachment_ids_override === undefined ? "Default" : "Custom"}
            </span>
          </dd>
        </dl>

        {draft && !editingMessage && !editingDelivery && (
          <div className="row" style={{ marginTop: 14 }}>
            <button
              type="button"
              className="secondary small"
              disabled={pending || !!editing}
              onClick={() => {
                setSubject(r.rendered_subject);
                setBody(r.rendered_body);
                setEditId(crypto.randomUUID());
                setEditPane("split");
                setError("");
                setEditing(r.id);
              }}
            >
              <Icon name="edit" size={14} />
              Edit message
            </button>
            <button
              type="button"
              className="secondary small"
              disabled={pending || !!editing}
              onClick={() => {
                setError("");
                setEditing(deliveryEditorId);
              }}
            >
              <Icon name="paperclip" size={14} />
              Edit CC &amp; attachments
            </button>
            {r.customized && (
              <button
                type="button"
                className="quiet small"
                disabled={pending || !!editing}
                onClick={() => {
                  void save(true);
                }}
              >
                Reset to template
              </button>
            )}
          </div>
        )}
      </div>

      {/* Inline Delivery Overrides Editor */}
      {editingDelivery && (
        <RecipientDeliveryEditor
          campaignId={campaignId}
          revision={revision}
          recipientId={r.id}
          to={r.recipient_email}
          defaults={defaults}
          ccOverride={r.cc_override ?? null}
          attachmentOverride={r.attachment_ids_override ?? null}
        />
      )}

      {/* Inline Message Editor */}
      {editingMessage ? (
        <form
          className="stage-edit-panel"
          onSubmit={e => {
            e.preventDefault();
            void save(false);
          }}
        >
          <label>
            Subject
            <input
              autoFocus
              required
              maxLength={998}
              value={subject}
              disabled={pending}
              onChange={e => {
                setSubject(e.target.value);
                setEditId(crypto.randomUUID());
              }}
            />
          </label>

          {isHtml ? (
            <>
              <div className="html-toolbar">
                <div className="segmented" role="group" aria-label="Edit layout">
                  <button
                    type="button"
                    className={editPane === "split" ? "segmented-active" : "quiet"}
                    onClick={() => setEditPane("split")}
                  >
                    Split
                  </button>
                  <button
                    type="button"
                    className={editPane === "code" ? "segmented-active" : "quiet"}
                    onClick={() => setEditPane("code")}
                  >
                    HTML code
                  </button>
                  <button
                    type="button"
                    className={editPane === "preview" ? "segmented-active" : "quiet"}
                    onClick={() => setEditPane("preview")}
                  >
                    Preview
                  </button>
                </div>
                {inlineFiles.length > 0 && (
                  <div className="row">
                    {inlineFiles.map(file => (
                      <button
                        key={file.id}
                        type="button"
                        className="quiet small"
                        disabled={pending}
                        onClick={() => {
                          if (editPane === "preview") setEditPane("split");
                          setBody(current => `${current}\n${buildInlineImgTag(file)}`);
                          setEditId(crypto.randomUUID());
                        }}
                      >
                        + {file.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className={`compose-split view-${editPane}`}>
                {editPane !== "preview" && (
                  <label style={{ margin: 0 }}>
                    HTML message
                    <textarea
                      className="code-editor"
                      required
                      maxLength={maxBodyLength}
                      value={body}
                      disabled={pending}
                      onChange={e => {
                        setBody(e.target.value);
                        setEditId(crypto.randomUUID());
                      }}
                    />
                  </label>
                )}
                {editPane !== "code" && (
                  <HtmlPreview html={body} inlineFiles={inlineFiles} title={`Preview for ${r.recipient_email}`} />
                )}
              </div>
            </>
          ) : (
            <label>
              Message
              <textarea
                className="plain-editor"
                required
                maxLength={maxBodyLength}
                value={body}
                disabled={pending}
                onChange={e => {
                  setBody(e.target.value);
                  setEditId(crypto.randomUUID());
                }}
              />
            </label>
          )}

          {warnings.length > 0 && (
            <div className="warning" role="status">
              <strong>Email client compatibility notes</strong>
              <ul>
                {warnings.map(w => (
                  <li key={w.code}>{w.message}</li>
                ))}
              </ul>
            </div>
          )}

          <p className="field-help">
            {isHtml
              ? "Edits apply to this recipient only. To upload new inline visuals, edit the campaign."
              : "Edits apply to this recipient only."}
          </p>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="small" disabled={pending || !subject.trim() || !body.trim()}>
              {pending ? "Saving…" : "Save message"}
            </button>
            <button
              type="button"
              className="secondary small"
              disabled={pending}
              onClick={() => {
                setEditing(null);
                setError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="email-body-stage">
          {r.error && (
            <p className="error" role="alert" style={{ marginTop: 0 }}>
              {r.error}
            </p>
          )}
          {error && (
            <p className="error" role="alert" style={{ marginTop: 0 }}>
              {error}
            </p>
          )}
          {isHtml ? (
            <>
              <HtmlPreview
                html={r.rendered_body}
                inlineFiles={inlineFiles}
                title={`Email to ${r.recipient_email}`}
                showSourceToggle
              />
              {warnings.length > 0 && (
                <div className="warning" role="status">
                  <strong>Email client compatibility notes</strong>
                  <ul>
                    {warnings.map(w => (
                      <li key={w.code}>{w.message}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <pre className="plain-body-view">{r.rendered_body}</pre>
          )}
        </div>
      )}
    </article>
  );
}
