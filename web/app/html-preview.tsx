"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Attachment } from "@/lib/delivery";
import { extractReferencedInlineIds, inferMediaType, simulateOutlookHtml } from "@/lib/html-email";
import { Icon } from "./icons";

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

function injectAutoHeightDocument(html: string, token: string, nonce: string) {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; img-src https: data:; style-src 'unsafe-inline'; font-src https: data:;">`;
  const reporter = `<script nonce="${nonce}">(function(){var t=${JSON.stringify(token)};var p=function(){var b=document.body,d=document.documentElement;var h=Math.max(b?b.scrollHeight:0,d?d.scrollHeight:0,b?Math.ceil(b.getBoundingClientRect().height):0);if(h>0)parent.postMessage({type:"outreach-preview-height",token:t,height:h},"*");};if(window.ResizeObserver&&document.body){new ResizeObserver(p).observe(document.body);}window.addEventListener("load",p);document.querySelectorAll("img").forEach(function(i){if(!i.complete)i.addEventListener("load",p);});p();setTimeout(p,120);setTimeout(p,450);})();</script>`;

  if (/^\s*(?:<!doctype\b|<html\b)/i.test(html)) {
    let doc = html;
    if (/<head\b[^>]*>/i.test(doc)) {
      doc = doc.replace(/<head\b[^>]*>/i, match => `${match}${cspMeta}`);
    } else if (/<html\b[^>]*>/i.test(doc)) {
      doc = doc.replace(/<html\b[^>]*>/i, match => `${match}<head>${cspMeta}</head>`);
    } else {
      doc = `${cspMeta}${doc}`;
    }
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${reporter}</body>`);
    } else {
      doc = `${doc}${reporter}`;
    }
    return doc;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${cspMeta}<style>body{margin:18px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#211307;line-height:1.55;overflow-wrap:anywhere;}img{max-width:100%;height:auto;}</style></head><body>${html}${reporter}</body></html>`;
}

export function HtmlPreview({
  html,
  inlineFiles = [],
  title = "HTML email preview",
  showSourceToggle = false,
  minHeight = 360,
}: {
  html: string;
  inlineFiles?: Attachment[];
  title?: string;
  showSourceToggle?: boolean;
  minHeight?: number;
}) {
  const reactId = useId();
  const nonceRef = useRef<string | null>(null);
  if (!nonceRef.current) {
    nonceRef.current = `${quickHash(reactId + Math.random().toString(36))}${Math.random().toString(36).slice(2, 10)}`;
  }
  const token = `p-${reactId}`;
  const modalToken = `m-${reactId}`;
  const nonce = nonceRef.current;

  const [viewMode, setViewMode] = useState<"rendered" | "source">("rendered");
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [clientMode, setClientMode] = useState<"modern" | "outlook">("modern");
  const [fullscreen, setFullscreen] = useState(false);
  const [frameHeight, setFrameHeight] = useState(Math.max(minHeight, 560));
  const [modalHeight, setModalHeight] = useState(720);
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

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || data.type !== "outreach-preview-height" || typeof data.height !== "number" || !Number.isFinite(data.height)) {
        return;
      }
      const next = Math.max(minHeight, Math.min(4800, Math.ceil(data.height) + 6));
      if (data.token === token) setFrameHeight(next);
      else if (data.token === modalToken) setModalHeight(next);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [token, modalToken, minHeight]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  const waitingForMedia = Boolean(missingKey) && !mediaError;

  const resolvedMarkup = useMemo(() => {
    if (waitingForMedia) return "";
    const base = clientMode === "outlook" ? simulateOutlookHtml(html) : html;
    return base.replace(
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, waitingForMedia, clientMode, filesById, mediaVersion]);

  const srcDoc = useMemo(
    () => (resolvedMarkup ? injectAutoHeightDocument(resolvedMarkup, token, nonce) : ""),
    [resolvedMarkup, token, nonce],
  );
  const modalSrcDoc = useMemo(
    () => (fullscreen && resolvedMarkup ? injectAutoHeightDocument(resolvedMarkup, modalToken, nonce) : ""),
    [fullscreen, resolvedMarkup, modalToken, nonce],
  );

  const iframeKey = useMemo(
    () => (resolvedMarkup ? `${clientMode}:${viewport}:${resolvedMarkup.length}:${quickHash(resolvedMarkup)}` : ""),
    [clientMode, viewport, resolvedMarkup],
  );

  const controls = (
    <div className="row">
      {viewMode === "rendered" && (
        <>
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
        </>
      )}
    </div>
  );

  return (
    <>
      <div className="html-preview-shell">
        <div className="html-preview-bar">
          <div className="row">
            {showSourceToggle ? (
              <div className="segmented" role="group" aria-label="Message view">
                <button
                  type="button"
                  className={viewMode === "rendered" ? "segmented-active" : "quiet"}
                  onClick={() => setViewMode("rendered")}
                >
                  <Icon name="eye" size={14} />
                  Rendered
                </button>
                <button
                  type="button"
                  className={viewMode === "source" ? "segmented-active" : "quiet"}
                  onClick={() => setViewMode("source")}
                >
                  <Icon name="code" size={14} />
                  HTML source
                </button>
              </div>
            ) : (
              <span className="muted">
                {clientMode === "outlook"
                  ? "Outlook-safe simulation"
                  : "Live preview"}
                {waitingForMedia ? " · Loading visuals…" : ""}
              </span>
            )}
          </div>
          <div className="row">
            {controls}
            {viewMode === "rendered" && (
              <button
                type="button"
                className="secondary small"
                title="Open full-screen preview"
                onClick={() => setFullscreen(true)}
              >
                <Icon name="expand" size={14} />
                Full screen
              </button>
            )}
          </div>
        </div>
        {mediaError && (
          <p className="error" role="alert" style={{ margin: "12px 14px" }}>
            {mediaError}
          </p>
        )}
        {viewMode === "source" ? (
          <pre className="html-source-view">{html}</pre>
        ) : (
          <div className={`html-preview-stage${viewport === "mobile" ? " html-preview-mobile" : ""}`}>
            {waitingForMedia ? (
              <div className="html-preview-frame html-preview-loading" role="status">
                Loading embedded visuals…
              </div>
            ) : (
              <iframe
                key={iframeKey}
                className="html-preview-frame"
                style={{ height: `${frameHeight}px` }}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                title={title}
                srcDoc={srcDoc}
              />
            )}
          </div>
        )}
      </div>

      {fullscreen && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onClick={e => {
            if (e.target === e.currentTarget) setFullscreen(false);
          }}
        >
          <div className="preview-modal-card">
            <div className="html-preview-bar">
              <strong>{title}</strong>
              <div className="row">
                {controls}
                <button type="button" className="secondary small" onClick={() => setFullscreen(false)}>
                  <Icon name="close" size={14} />
                  Close
                </button>
              </div>
            </div>
            <div className={`preview-modal-body${viewport === "mobile" ? " html-preview-mobile" : ""}`}>
              <iframe
                key={`modal:${iframeKey}`}
                className="html-preview-frame"
                style={{ height: `${modalHeight}px` }}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                title={`${title} (full screen)`}
                srcDoc={modalSrcDoc}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
