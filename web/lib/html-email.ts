export const MAX_PLAIN_BODY_LENGTH = 100_000;
export const MAX_HTML_BODY_LENGTH = 1_000_000;
export const MAX_HTML_IMPORT_BYTES = 25_000_000;

export const INLINE_MEDIA_TYPES = new Set([
  "image/gif",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

export const INLINE_MEDIA_ACCEPT =
  ".gif,.png,.jpg,.jpeg,.webp,.svg,image/gif,image/png,image/jpeg,image/webp,image/svg+xml";

export type HtmlWarning = {
  code: "svg" | "css_animation" | "css_gradient" | "media_tag" | "data_uri" | "insecure_http" | "gmail_clip";
  message: string;
};

export function normalizeMediaType(contentType: string) {
  return contentType.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isInlineMediaType(contentType: string) {
  return INLINE_MEDIA_TYPES.has(normalizeMediaType(contentType));
}

export function inferMediaType(name: string, contentType: string) {
  const normalized = normalizeMediaType(contentType);
  if (INLINE_MEDIA_TYPES.has(normalized)) return normalized;
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "gif") return "image/gif";
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  return normalized || "application/octet-stream";
}

export function inlineContentId(id: string) {
  return `media-${id.toLowerCase()}`;
}

export function inlineCidUrl(id: string) {
  return `cid:${inlineContentId(id)}`;
}

export function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function decodeHtmlEntities(value: string) {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);?/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

const CID_MEDIA_PATTERN = /^cid:media-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function extractRawUrls(html: string) {
  const urls: string[] = [];
  const attrPattern = /\b(?:src|href|xlink:href|action|formaction|poster|background)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
  for (const match of html.matchAll(attrPattern)) {
    urls.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  const cssUrlPattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']+))\s*\)/gi;
  for (const match of html.matchAll(cssUrlPattern)) {
    urls.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return urls;
}

export function extractReferencedInlineIds(html: string) {
  const ids = new Set<string>();
  for (const raw of extractRawUrls(html)) {
    const trimmed = raw.trim();
    const match = CID_MEDIA_PATTERN.exec(trimmed);
    if (match) ids.add(match[1].toLowerCase());
  }
  return [...ids];
}

export function validateHtmlEmail(html: string, allowedInlineIds: string[] = []) {
  if (!html.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(html)) {
    throw Error("Invalid HTML message content.");
  }
  if (html.length > MAX_HTML_BODY_LENGTH) {
    throw Error(`HTML message exceeds ${MAX_HTML_BODY_LENGTH.toLocaleString()} characters.`);
  }
  if (/<\s*(script|iframe|object|embed|applet|base|form|frameset|frame)\b/i.test(html)) {
    throw Error("Disallowed HTML tag detected. Remove <script>, <iframe>, <object>, <embed>, <base>, or <form>.");
  }
  if (/<\s*meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh\b/i.test(html)) {
    throw Error("Meta refresh redirects are not allowed in emails.");
  }
  for (const tagMatch of html.matchAll(/<[a-zA-Z][^>]*>/g)) {
    const tag = tagMatch[0];
    if (/[\s/"']on[a-z]+\s*=/i.test(tag)) {
      throw Error("Inline JavaScript event handlers (on*) are not allowed in HTML emails.");
    }
  }
  const allowed = new Set(allowedInlineIds.map(id => id.toLowerCase()));
  const referenced = new Set<string>();
  for (const raw of extractRawUrls(html)) {
    const decoded = decodeHtmlEntities(raw).replace(/[\s\x00-\x1f]+/g, "").toLowerCase();
    if (decoded.startsWith("javascript:") || decoded.startsWith("vbscript:")) {
      throw Error("JavaScript and VBScript URLs are not allowed in HTML emails.");
    }
    if (decoded.startsWith("data:text/html") || decoded.startsWith("data:application/")) {
      throw Error("Executable data: URLs are not allowed in HTML emails.");
    }
    const trimmed = raw.trim();
    if (/^cid:/i.test(trimmed)) {
      const match = CID_MEDIA_PATTERN.exec(trimmed);
      if (!match || !allowed.has(match[1].toLowerCase())) {
        throw Error("Every cid: visual reference must belong to this campaign's uploaded inline visuals.");
      }
      referenced.add(match[1].toLowerCase());
    }
  }
  return [...referenced];
}

export function analyzeHtmlCompatibility(
  html: string,
  inlineFiles: { id: string; name: string; content_type: string }[] = [],
): HtmlWarning[] {
  const warnings: HtmlWarning[] = [];
  const referencedIds = new Set(extractReferencedInlineIds(html));
  const hasInlineSvgFile = inlineFiles.some(
    file =>
      (referencedIds.size === 0 || referencedIds.has(file.id.toLowerCase())) &&
      normalizeMediaType(file.content_type) === "image/svg+xml",
  );
  const hasSvgImgSrc = extractRawUrls(html).some(url => /\.svg(?:$|[?#])/i.test(url.trim()));
  if (/<\s*svg\b/i.test(html) || hasInlineSvgFile || hasSvgImgSrc) {
    warnings.push({
      code: "svg",
      message:
        "SVG graphics and inline <svg> are stripped by Gmail and Outlook (they render mainly in Apple Mail). Use animated GIF or PNG for universal delivery.",
    });
  }
  if (/@keyframes\b|animation(?:-name)?\s*:/i.test(html)) {
    warnings.push({
      code: "css_animation",
      message:
        "CSS animations are ignored by Gmail and most Outlook clients. Use an animated GIF for cross-client motion.",
    });
  }
  const hasAnyGradient = /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(html);
  if (hasAnyGradient) {
    let missingFallback = false;
    for (const tagMatch of html.matchAll(/<[a-zA-Z][^>]*>/g)) {
      const tag = tagMatch[0];
      if (!/(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(tag)) continue;
      const usesBackgroundShorthand = /(?:^|[;"'\s])background\s*:\s*[^;"']*gradient\s*\(/i.test(tag);
      const hasSolidFallback = /\bbgcolor\s*=/i.test(tag) || /(?:^|[;"'\s])background-color\s*:/i.test(tag);
      if (usesBackgroundShorthand || !hasSolidFallback) {
        missingFallback = true;
        break;
      }
    }
    warnings.push({
      code: "css_gradient",
      message: missingFallback
        ? "CSS gradients in background: shorthand are stripped by Outlook, turning the area white/transparent (light text can become invisible). Set a solid bgcolor and background-color fallback, and put gradients only in background-image:."
        : "CSS gradients are ignored by Outlook; verify solid bgcolor and background-color fallbacks using Outlook-safe preview.",
    });
  }
  if (/<\s*(video|audio)\b/i.test(html)) {
    warnings.push({
      code: "media_tag",
      message:
        "<video> and <audio> tags are blocked by Gmail and Outlook. Use an animated GIF with a link instead.",
    });
  }
  if (extractRawUrls(html).some(url => /^data:/i.test(url.trim()))) {
    warnings.push({
      code: "data_uri",
      message:
        "Inline data: URIs are blocked by Gmail and Outlook. Upload visuals below to embed via CID or use an https:// image URL.",
    });
  }
  if (extractRawUrls(html).some(url => /^http:\/\//i.test(url.trim()))) {
    warnings.push({
      code: "insecure_http",
      message:
        "Non-HTTPS (http://) image URLs are blocked by most email clients. Use https:// or upload as an inline visual.",
    });
  }
  if (new TextEncoder().encode(html).length > 100_000) {
    warnings.push({
      code: "gmail_clip",
      message:
        "HTML exceeds 100 KB; Gmail may clip the bottom of the message behind a 'View entire message' link.",
    });
  }
  return warnings;
}

function stripAtKeyframes(css: string) {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const match = /@(?:-\w+-)?keyframes\b/i.exec(css.slice(i));
    if (!match) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, i + match.index);
    const open = css.indexOf("{", i + match.index);
    if (open === -1) break;
    let depth = 0;
    let cursor = open;
    for (; cursor < css.length; cursor++) {
      if (css[cursor] === "{") depth++;
      else if (css[cursor] === "}") {
        depth--;
        if (depth === 0) {
          cursor++;
          break;
        }
      }
    }
    i = cursor;
  }
  return out;
}

function stripOutlookDeclarations(declarations: string) {
  const parts: string[] = [];
  let current = "";
  let parenDepth = 0;
  let quote: string | null = null;
  for (let i = 0; i < declarations.length; i++) {
    const ch = declarations[i];
    if (quote) {
      current += ch;
      if (ch === quote && declarations[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(") {
      parenDepth++;
      current += ch;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === ";" && parenDepth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);
  const kept = parts.filter(part => {
    const colon = part.indexOf(":");
    if (colon === -1) return false;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1);
    if (prop === "animation" || prop.startsWith("animation-")) return false;
    if ((prop === "background" || prop === "background-image") && /gradient\s*\(/i.test(val)) return false;
    return true;
  });
  return kept.map(part => part.trim()).filter(Boolean).join(";");
}

/**
 * Approximates Outlook's HTML/CSS stripping for previewing:
 * removes <svg>, <video>/<audio>, @keyframes/animation, CSS gradients,
 * raw data: image URIs, and .svg image sources while preserving solid
 * bgcolor/background-color fallbacks and non-SVG cid: inline images.
 */
export function simulateOutlookHtml(html: string) {
  let out = html
    .replace(/<\s*svg\b[\s\S]*?<\s*\/\s*svg\s*>/gi, "")
    .replace(/<\s*svg\b[^>]*\/\s*>/gi, "")
    .replace(/<\s*(video|audio)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*(video|audio)\b[^>]*\/\s*>/gi, "");

  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_, attrs: string, css: string) => {
    const cleaned = stripAtKeyframes(css).replace(/([^{}]+)\{([^{}]*)\}/g, (block, sel: string, body: string) => {
      if (sel.trim().startsWith("@")) return block;
      return `${sel}{${stripOutlookDeclarations(body)}}`;
    });
    return `<style${attrs}>${cleaned}</style>`;
  });

  out = out.replace(
    /(\bstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (_, prefix: string, doubleVal?: string, singleVal?: string) => {
      const quote = doubleVal !== undefined ? '"' : "'";
      const cleaned = stripOutlookDeclarations(doubleVal ?? singleVal ?? "");
      return `${prefix}${quote}${cleaned}${quote}`;
    },
  );

  // Outlook blocks raw data: image URIs and .svg image sources (inline CID images are substituted later).
  out = out.replace(
    /(\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (match, prefix: string, doubleVal?: string, singleVal?: string) => {
      const value = (doubleVal ?? singleVal ?? "").trim();
      if (/^data:/i.test(value) || /\.svg(?:$|[?#])/i.test(value)) {
        const quote = doubleVal !== undefined ? '"' : "'";
        return `${prefix}${quote}${quote}`;
      }
      return match;
    },
  );

  return out;
}

export function buildInlineImgTag(file: { id: string; name: string }) {
  const alt = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Embedded visual";
  return `<img src="${inlineCidUrl(file.id)}" alt="${escapeHtml(alt)}" style="display:block;max-width:100%;height:auto;border:0;border-radius:8px;" />`;
}

export function mediaFormatBadge(contentType: string, name: string) {
  const type = inferMediaType(name, contentType);
  if (type === "image/gif") return { label: "GIF · Animated", tone: "active" as const };
  if (type === "image/svg+xml") return { label: "SVG · Apple Mail only", tone: "queued" as const };
  if (type === "image/png") return { label: "PNG · Universal", tone: "draft" as const };
  if (type === "image/jpeg") return { label: "JPEG · Universal", tone: "draft" as const };
  if (type === "image/webp") return { label: "WebP · Modern clients", tone: "draft" as const };
  return { label: "Image", tone: "inactive" as const };
}

export type ExtractedInlineImage = {
  id: string;
  name: string;
  contentType: string;
  bytes: Uint8Array;
};

const DATA_IMAGE_PATTERN =
  /data:image\/(gif|png|jpeg|jpg|webp|svg\+xml)(?:;[a-z0-9.+-]+=[^;,"'\s)]+)*;base64,([A-Za-z0-9+/=\s]+)/gi;

function mimeToExt(mime: string) {
  if (mime === "image/gif") return "gif";
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/svg+xml") return "svg";
  return "bin";
}

function decodeBase64ToBytes(encoded: string) {
  const cleaned = encoded.replace(/\s+/g, "");
  if (!cleaned) return null;
  try {
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Extracts embedded base64 data:image/... URIs from imported HTML, deduplicates
 * identical payloads, and replaces them with cid:media-<uuid> references.
 */
export function extractBase64Images(
  html: string,
  createId: () => string = () => crypto.randomUUID(),
  existingNames: Iterable<string> = [],
): { html: string; images: ExtractedInlineImage[] } {
  const usedNames = new Set([...existingNames].map(name => name.toLowerCase()));
  const byPayload = new Map<string, ExtractedInlineImage>();
  const images: ExtractedInlineImage[] = [];
  let counter = 1;

  const rewritten = html.replace(DATA_IMAGE_PATTERN, (match, subtype: string, encoded: string) => {
    const normalizedSubtype = subtype.toLowerCase() === "jpg" ? "jpeg" : subtype.toLowerCase();
    const contentType = `image/${normalizedSubtype}`;
    const cleaned = encoded.replace(/\s+/g, "");
    const cacheKey = `${contentType}:${cleaned}`;
    let entry = byPayload.get(cacheKey);
    if (!entry) {
      const bytes = decodeBase64ToBytes(cleaned);
      if (!bytes) return match;
      const ext = mimeToExt(contentType);
      let name = `embedded-${counter}.${ext}`;
      while (usedNames.has(name.toLowerCase())) {
        counter++;
        name = `embedded-${counter}.${ext}`;
      }
      counter++;
      usedNames.add(name.toLowerCase());
      entry = { id: createId(), name, contentType, bytes };
      byPayload.set(cacheKey, entry);
      images.push(entry);
    }
    return inlineCidUrl(entry.id);
  });

  return { html: rewritten, images };
}
