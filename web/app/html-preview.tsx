"use client";

import { useEffect, useMemo, useState } from "react";
import type { Attachment } from "@/lib/delivery";
import { extractReferencedInlineIds, inferMediaType, simulateOutlookHtml } from "@/lib/html-email";

const resolvedDataUrlCache = new Map<string, string>();
const pendingDataUrlCache = new Map<string, Promise<string>>();

function cacheKey(file: Attachment) {
  return `${file.id.toLowerCase()}:${file.content_type}`;
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fetchInlineDataUrl(file: Attachment) {
  const key = cacheKey(file);
  const cached = resolvedDataUrlCache.get(key);
  if (cached) return Promise.resolve(cached);
  let pending = pendingDataUrlCache.get(key);
  if (!pending) {
    pending = fetch(`/api/attachments/${file.id}`)
      .then(async response => {
        if (!response.ok) throw Error("Could not load inline visual.");
        const buffer = await response.arrayBuffer();
        const mime = inferMediaType(file.name, file.content_type);
        const dataUrl = `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`;
        resolvedDataUrlCache.set(key, dataUrl);
        return dataUrl;
      })
      .catch(error => {
        pendingDataUrlCache.delete(key);
        throw error;
      });
    pendingDataUrlCache.set(key, pending);
  }
  return pending;
}

function quickHash(value: string) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function wrapHtmlDocument(html: string) {
  if (/^\s*(?:<!doctype\b|<html\b)/i.test(html)) return html;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#172033;line-height:1.55;overflow-wrap:anywhere;}img{max-width:100%;height:auto;}</style></head><body>${html}</body></html>`;
}

export function HtmlPreview({
  html,
  inlineFiles = [],
  title = "HTML email preview",
  compact = false,
}: {
  html: string;
  inlineFiles?: Attachment[];
  title?: string;
  compact?: boolean;
}) {
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [clientMode, setClientMode] = useState<"modern" | "outlook">("modern");
  const [mediaVersion, setMediaVersion] = useState(0);
  const [mediaError, setMediaError] = useState("");
  const referencedIds = useMemo(() => extractReferencedInlineIds(html), [html]);
  const inlineSignature = inlineFiles.map(file => `${file.id.toLowerCase()}:${file.content_type}:${file.name}`).join("|");
  const filesById = useMemo(
    () => new Map(inlineFiles.map(file => [file.id.toLowerCase(), file])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inlineSignature],
  );
  const missingKey = useMemo(
    () =>
      referencedIds
        .filter(id => {
          const file = filesById.get(id);
          return Boolean(file && !resolvedDataUrlCache.has(cacheKey(file)));
        })
        .join(","),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [referencedIds, filesById, mediaVersion],
  );

  useEffect(() => {
    if (!missingKey) return;
    let cancelled = false;
    setMediaError("");
    const ids = missingKey.split(",");
    Promise.all(
      ids.map(async id => {
        const file = filesById.get(id)!;
        await fetchInlineDataUrl(file);
      }),
    )
      .then(() => {
        if (!cancelled) setMediaVersion(v => v + 1);
      })
      .catch(() => {
        if (!cancelled) setMediaError("Could not load one or more inline visuals for preview.");
      });
    return () => {
      cancelled = true;
    };
  }, [missingKey, filesById]);

  const waitingForMedia = Boolean(missingKey) && !mediaError;

  const srcDoc = useMemo(() => {
    if (waitingForMedia) return "";
    const base = clientMode === "outlook" ? simulateOutlookHtml(html) : html;
    const replaced = base.replace(
      /cid:media-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
      (match, id: string) => {
        const lower = id.toLowerCase();
        const file = filesById.get(lower);
        if (!file) return match;
        if (clientMode === "outlook" && inferMediaType(file.name, file.content_type) === "image/svg+xml") {
          return "";
        }
        return resolvedDataUrlCache.get(cacheKey(file)) ?? match;
      },
    );
    return wrapHtmlDocument(replaced);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, waitingForMedia, clientMode, filesById, mediaVersion]);

  const iframeKey = useMemo(
    () => (srcDoc ? `${clientMode}:${srcDoc.length}:${quickHash(srcDoc)}` : ""),
    [clientMode, srcDoc],
  );

  return (
    <div className="html-preview-shell">
      <div className="html-preview-bar">
        <span className="field-help">
          {clientMode === "outlook"
            ? "Outlook-safe simulation (gradients, SVG & CSS animations stripped)"
            : "Sandboxed preview (scripts disabled)"}
          {waitingForMedia ? " · Loading visuals…" : ""}
        </span>
        <div className="row">
          <div className="segmented" role="group" aria-label="Email client simulation">
            <button
              type="button"
              className={clientMode === "modern" ? "segmented-active" : "quiet"}
              onClick={() => setClientMode("modern")}
            >
              Modern
            </button>
            <button
              type="button"
              className={clientMode === "outlook" ? "segmented-active" : "quiet"}
              onClick={() => setClientMode("outlook")}
            >
              Outlook-safe
            </button>
          </div>
          <div className="segmented" role="group" aria-label="Preview width">
            <button
              type="button"
              className={viewport === "desktop" ? "segmented-active" : "quiet"}
              onClick={() => setViewport("desktop")}
            >
              Desktop
            </button>
            <button
              type="button"
              className={viewport === "mobile" ? "segmented-active" : "quiet"}
              onClick={() => setViewport("mobile")}
            >
              Mobile
            </button>
          </div>
        </div>
      </div>
      {mediaError && (
        <p className="error" role="alert">
          {mediaError}
        </p>
      )}
      <div className={`html-preview-stage${viewport === "mobile" ? " html-preview-mobile" : ""}`}>
        {waitingForMedia ? (
          <div className={`html-preview-frame html-preview-loading${compact ? " html-preview-compact" : ""}`} role="status">
            Loading embedded visuals…
          </div>
        ) : (
          <iframe
            key={iframeKey}
            className={`html-preview-frame${compact ? " html-preview-compact" : ""}`}
            sandbox=""
            referrerPolicy="no-referrer"
            title={title}
            srcDoc={srcDoc}
          />
        )}
      </div>
    </div>
  );
}
