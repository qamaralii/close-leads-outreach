"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, formatFileSize, type Attachment } from "@/lib/delivery";
import {
  buildInlineImgTag,
  inferMediaType,
  INLINE_MEDIA_ACCEPT,
  inlineCidUrl,
  isInlineMediaType,
  mediaFormatBadge,
} from "@/lib/html-email";

type Upload = { id: string; file: File; contentType: string; progress: number; error: string; uploading: boolean };

export function InlineMediaFields({
  ids,
  onChange,
  onInsert,
  onFilesChange,
  otherFileCount,
  otherFileBytes,
  disabled,
  onBusy,
}: {
  ids: string[];
  onChange: (ids: string[]) => void;
  onInsert: (snippet: string) => void;
  onFilesChange?: (files: Attachment[]) => void;
  otherFileCount: number;
  otherFileBytes: number;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const fieldId = useId();
  const [files, setFiles] = useState<Record<string, Attachment>>({});
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [error, setError] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const transfers = useRef(new Set<XMLHttpRequest>());
  const latestIds = useRef(ids);
  latestIds.current = ids;

  const metadataMissing = ids.some(fileId => !files[fileId]);
  useEffect(() => {
    onBusy(metadataMissing || uploads.length > 0);
  }, [metadataMissing, uploads.length, onBusy]);
  useEffect(() => () => {
    transfers.current.forEach(xhr => xhr.abort());
  }, []);

  useEffect(() => {
    const missing = ids.filter(fileId => !files[fileId]);
    if (!missing.length) return;
    const controller = new AbortController();
    fetch(`/api/attachments?ids=${missing.join(",")}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error("Could not load inline visual details. Remove unavailable files or upload again.");
        const data = await response.json();
        setFiles(current => ({
          ...current,
          ...Object.fromEntries(data.files.map((file: Attachment) => [file.id, file])),
        }));
      })
      .catch(e => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [ids, files]);

  useEffect(() => {
    if (!onFilesChange) return;
    onFilesChange(ids.map(id => files[id]).filter((file): file is Attachment => Boolean(file)));
  }, [ids, files, onFilesChange]);

  async function upload(item: Upload) {
    setUploads(current => current.map(u => (u.id === item.id ? { ...u, uploading: true, error: "" } : u)));
    try {
      const start = await fetch("/api/attachments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: item.id,
          name: item.file.name,
          size: item.file.size,
          contentType: item.contentType,
        }),
      });
      const data = await start.json();
      if (!start.ok) throw Error(data.error || "Upload unavailable.");
      if (!data.ready) {
        await new Promise<void>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          transfers.current.add(xhr);
          xhr.open("PUT", data.uploadUrl);
          xhr.setRequestHeader("Content-Type", item.contentType);
          for (const [name, value] of Object.entries(data.uploadHeaders ?? {})) {
            xhr.setRequestHeader(name, String(value));
          }
          xhr.upload.onprogress = e => {
            if (e.lengthComputable) {
              setUploads(current =>
                current.map(u => (u.id === item.id ? { ...u, progress: Math.round((e.loaded / e.total) * 100) } : u)),
              );
            }
          };
          xhr.onload = () => {
            transfers.current.delete(xhr);
            if (
              (xhr.status >= 200 && xhr.status < 300) ||
              xhr.status === 409 ||
              (xhr.status === 400 && xhr.responseText.includes("Duplicate"))
            ) {
              resolve();
            } else {
              reject(Error("Visual transfer failed. Retry this upload."));
            }
          };
          xhr.onerror = xhr.onabort = () => {
            transfers.current.delete(xhr);
            reject(Error("Upload interrupted. Retry this file."));
          };
          xhr.send(item.file);
        });
      }
      const finish = await fetch(`/api/attachments/${item.id}`, { method: "POST" });
      const result = await finish.json();
      if (!finish.ok) throw Error(result.error || "Could not verify upload.");
      setFiles(current => ({ ...current, [item.id]: result.file }));
      setUploads(current => current.filter(u => u.id !== item.id));
      return result.file as Attachment;
    } catch (e) {
      setUploads(current =>
        current.map(u =>
          u.id === item.id ? { ...u, uploading: false, error: e instanceof Error ? e.message : "Upload failed." } : u,
        ),
      );
      return null;
    }
  }

  async function choose(selected: File[]) {
    if (!selected.length) return;
    const prepared = selected.map(file => ({ file, contentType: inferMediaType(file.name, file.type) }));
    if (prepared.some(item => !isInlineMediaType(item.contentType))) {
      setError("Inline visuals support GIF, PNG, JPEG, WebP, and SVG. Use Attachments below for other file types.");
      return;
    }
    const inlineBytes = ids.reduce((sum, fileId) => sum + (files[fileId]?.size_bytes ?? 0), 0);
    const addedBytes = selected.reduce((sum, file) => sum + file.size, 0);
    if (
      selected.some(file => !file.size) ||
      ids.length + otherFileCount + selected.length > MAX_ATTACHMENTS ||
      inlineBytes + otherFileBytes + addedBytes > MAX_ATTACHMENT_BYTES
    ) {
      setError("Combined inline visuals and attachments cannot exceed 20 files or 25 MB per email.");
      return;
    }
    const existingNames = new Set(ids.map(fileId => files[fileId]?.name.toLowerCase()).filter(Boolean));
    for (const file of selected) {
      const lower = file.name.toLowerCase();
      if (existingNames.has(lower)) {
        setError("Use distinct filenames across inline visuals and attachments.");
        return;
      }
      existingNames.add(lower);
    }
    setError("");
    const items: Upload[] = prepared.map(({ file, contentType }) => ({
      id: crypto.randomUUID(),
      file,
      contentType,
      progress: 0,
      error: "",
      uploading: true,
    }));
    setUploads(current => [...current, ...items]);
    for (const item of items) {
      const uploaded = await upload(item);
      if (uploaded) {
        const next = [...latestIds.current, uploaded.id];
        latestIds.current = next;
        onChange(next);
      }
    }
  }

  async function copyCid(fileId: string) {
    try {
      await navigator.clipboard.writeText(inlineCidUrl(fileId));
      setCopiedId(fileId);
      setTimeout(() => setCopiedId(current => (current === fileId ? "" : current)), 1800);
    } catch {
      setError(`Copy this CID URL manually: ${inlineCidUrl(fileId)}`);
    }
  }

  return (
    <div className="inline-media-panel">
      <label htmlFor={`${fieldId}-media`}>
        Embedded visuals (CID){" "}
        <span className="field-help">GIF (animated), PNG, JPEG, WebP, or SVG · shares 25 MB email limit</span>
      </label>
      <div
        className="file-drop"
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault();
          if (!disabled && !uploads.length && !metadataMissing) void choose([...e.dataTransfer.files]);
        }}
      >
        <input
          id={`${fieldId}-media`}
          type="file"
          accept={INLINE_MEDIA_ACCEPT}
          multiple
          disabled={disabled || !!uploads.length || metadataMissing}
          onChange={e => {
            if (e.target.files) void choose([...e.target.files]);
            e.target.value = "";
          }}
        />
        <span className="field-help">
          Upload an animated GIF, image, or SVG, then click <strong>Insert &lt;img&gt;</strong> to embed it in your
          HTML. Hosted <code>https://</code> image URLs also work directly in HTML.
        </span>
      </div>
      <ul className="attachment-list inline-media-list">
        {ids.map(fileId => {
          const file = files[fileId];
          const badge = file ? mediaFormatBadge(file.content_type, file.name) : null;
          return (
            <li key={fileId}>
              <span>
                <span className="inline-media-meta">
                  <a href={`/api/attachments/${fileId}`} target="_blank" rel="noreferrer">
                    {file?.name || "Visual details unavailable"}
                  </a>
                  {badge && <span className={`badge badge-${badge.tone}`}>{badge.label}</span>}
                </span>
                <small>
                  {file ? formatFileSize(file.size_bytes) : "Loading…"} · <code>{inlineCidUrl(fileId)}</code>
                </small>
              </span>
              <div className="row">
                {file && (
                  <>
                    <button
                      type="button"
                      className="secondary"
                      disabled={disabled}
                      onClick={() => onInsert(buildInlineImgTag(file))}
                    >
                      Insert &lt;img&gt;
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      disabled={disabled}
                      onClick={() => void copyCid(file.id)}
                    >
                      {copiedId === file.id ? "Copied" : "Copy CID"}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="quiet"
                  disabled={disabled}
                  onClick={() => {
                    setError("");
                    onChange(ids.filter(id => id !== fileId));
                  }}
                >
                  Remove
                </button>
              </div>
            </li>
          );
        })}
        {uploads.map(item => (
          <li key={item.id}>
            <span>
              {item.file.name}
              <small role="status">{item.error || `Uploading and verifying… ${item.progress}%`}</small>
              {item.uploading && (
                <progress max={100} value={item.progress} aria-label={`Uploading ${item.file.name}`} />
              )}
            </span>
            {!item.uploading && (
              <div className="row">
                <button
                  type="button"
                  className="secondary"
                  onClick={async () => {
                    const uploaded = await upload(item);
                    if (uploaded) onChange([...latestIds.current, uploaded.id]);
                  }}
                >
                  Retry
                </button>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setUploads(current => current.filter(u => u.id !== item.id))}
                >
                  Remove
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
