"use client";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { editMessage } from "../../actions";
import { RecipientDelivery } from "./delivery-editor";
import { HtmlPreview } from "../../html-preview";
import type { Attachment, Delivery } from "@/lib/delivery";
import { analyzeHtmlCompatibility, buildInlineImgTag, MAX_HTML_BODY_LENGTH, MAX_PLAIN_BODY_LENGTH } from "@/lib/html-email";

const ReviewContext = createContext<{ editing: string | null; setEditing: (id: string | null) => void }>({ editing: null, setEditing: () => {} });
export function ReviewProvider({ children }: { children: ReactNode }) {
  const [editing, setEditing] = useState<string | null>(null);
  return <ReviewContext.Provider value={{ editing, setEditing }}>{children}</ReviewContext.Provider>;
}
export function useReview() { return useContext(ReviewContext); }
type Recipient = { id: string; recipient_email: string; rendered_subject: string; rendered_body: string; status: string; error: string | null; customized: boolean; cc_override?: string[] | null; attachment_ids_override?: string[] | null };
export function MessageCard({ recipient: r, campaignId, revision, draft, isHtml = false, defaults = { cc: [], attachmentIds: [] }, files = [], inlineFiles = [] }: { recipient: Recipient; campaignId: string; revision: number; draft: boolean; isHtml?: boolean; defaults?: Delivery; files?: Attachment[]; inlineFiles?: Attachment[] }) {
  const router = useRouter(), { editing, setEditing } = useReview();
  const [subject, setSubject] = useState(r.rendered_subject), [body, setBody] = useState(r.rendered_body);
  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered");
  const [editTab, setEditTab] = useState<"edit" | "preview">("edit");
  const [error, setError] = useState(""), [pending, setPending] = useState(false), [editId, setEditId] = useState("");
  const [resetId, setResetId] = useState(""), [resetting, setResetting] = useState(false);
  const open = editing === r.id && !resetting;
  const maxBodyLength = isHtml ? MAX_HTML_BODY_LENGTH : MAX_PLAIN_BODY_LENGTH;
  const warnings = useMemo(() => (isHtml ? analyzeHtmlCompatibility(open ? body : r.rendered_body, inlineFiles) : []), [isHtml, open, body, r.rendered_body, inlineFiles]);
  async function save(reset: boolean) {
    const token = (reset ? resetId : editId) || crypto.randomUUID();
    if (reset) { setResetId(token); setResetting(true); setEditing(r.id); } else setEditId(token);
    setPending(true); setError("");
    try {
      const result = await editMessage({ campaignId, revision, recipientId: r.id, editId: token, reset, subject, body });
      if (result.error) setError(result.error);
      else { setEditing(null); router.refresh(); }
    } catch { setError("Response lost. Retry unchanged input or refresh to check the saved message."); }
    finally { setPending(false); if (reset) { setResetting(false); setEditing(null); } }
  }
  return <article className="message-card"><div className="panel-heading"><div><span className="card-label">Recipient</span><h2>{r.recipient_email}</h2></div><div className="row">{r.customized && <span className="badge badge-customized">Customized</span>}<span className={`badge badge-${r.status}`}>{r.status}</span></div></div>
    {open ? <form onSubmit={e => { e.preventDefault(); void save(false); }}>
      <label>Subject<input autoFocus required maxLength={998} value={subject} disabled={pending} onChange={e => { setSubject(e.target.value); setEditId(crypto.randomUUID()); }} /></label>
      {isHtml && <div className="html-toolbar">
        <div className="segmented" role="group" aria-label="Edit view">
          <button type="button" className={editTab === "edit" ? "segmented-active" : "quiet"} onClick={() => setEditTab("edit")}>HTML code</button>
          <button type="button" className={editTab === "preview" ? "segmented-active" : "quiet"} onClick={() => setEditTab("preview")}>Preview</button>
        </div>
        {inlineFiles.length > 0 && <div className="row">{inlineFiles.map(file => <button key={file.id} type="button" className="quiet" disabled={pending} onClick={() => { setEditTab("edit"); setBody(current => `${current}\n${buildInlineImgTag(file)}`); setEditId(crypto.randomUUID()); }}>+ {file.name}</button>)}</div>}
      </div>}
      {isHtml && editTab === "preview" ? <div className="composer-preview-wrap"><HtmlPreview html={body} inlineFiles={inlineFiles} title={`Preview for ${r.recipient_email}`} compact /></div> : <label>{isHtml ? "HTML message" : "Message"}<textarea className={isHtml ? "code-editor" : undefined} required maxLength={maxBodyLength} value={body} disabled={pending} onChange={e => { setBody(e.target.value); setEditId(crypto.randomUUID()); }} /></label>}
      {warnings.length > 0 && <div className="warning compat-warnings" role="status"><strong>Email client compatibility notes</strong><ul>{warnings.map(w => <li key={w.code}>{w.message}</li>)}</ul></div>}
      <p className="field-help">{isHtml ? "Edit the rendered HTML for this recipient only. To add new inline visuals, edit the campaign." : "Edit the filled-in text for this recipient only."}</p>
      <div className="row"><button disabled={pending || !subject.trim() || !body.trim()}>{pending ? "Saving…" : "Save message"}</button><button type="button" className="secondary" disabled={pending} onClick={() => { setEditing(null); setEditTab("edit"); setError(""); }}>Cancel</button></div>
    </form> : <>
      <h3>{r.rendered_subject}</h3>
      {isHtml ? <div className="message-html-view">
        <div className="html-toolbar">
          <div className="segmented" role="group" aria-label="Message view">
            <button type="button" className={viewMode === "rendered" ? "segmented-active" : "quiet"} onClick={() => setViewMode("rendered")}>Rendered email</button>
            <button type="button" className={viewMode === "source" ? "segmented-active" : "quiet"} onClick={() => setViewMode("source")}>HTML source</button>
          </div>
        </div>
        {viewMode === "rendered" ? <HtmlPreview html={r.rendered_body} inlineFiles={inlineFiles} title={`Saved HTML email for ${r.recipient_email}`} compact /> : <pre className="html-source-view">{r.rendered_body}</pre>}
        {warnings.length > 0 && <div className="warning compat-warnings" role="status"><strong>Email client compatibility notes</strong><ul>{warnings.map(w => <li key={w.code}>{w.message}</li>)}</ul></div>}
      </div> : <pre>{r.rendered_body}</pre>}
      {draft && <div className="row"><button className="secondary" disabled={pending || !!editing} onClick={() => { setSubject(r.rendered_subject); setBody(r.rendered_body); setEditId(crypto.randomUUID()); setEditTab("edit"); setError(""); setEditing(r.id); }}>Edit message</button>{r.customized && <button className="quiet" disabled={pending || !!editing} onClick={() => { void save(true); }}>Reset to campaign template</button>}</div>}
    </>}
    <RecipientDelivery campaignId={campaignId} revision={revision} recipientId={r.id} to={r.recipient_email} defaults={defaults} ccOverride={r.cc_override ?? null} attachmentOverride={r.attachment_ids_override ?? null} files={files} draft={draft} />
    {error && <p className="error" role="alert">{error}</p>}{r.error && <p className="error" role="alert">{r.error}</p>}
  </article>;
}
