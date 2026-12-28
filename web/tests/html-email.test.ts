import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requestSchema, resolvePreview, validateMessage, type Lead } from "../lib/preview";
import { analyzeHtmlCompatibility, buildInlineImgTag, extractBase64Images, inlineCidUrl, simulateOutlookHtml, validateHtmlEmail } from "../lib/html-email";

const lead: Lead = {
  close_lead_id: "lead_A",
  company_name: "AT&T <Labs>",
  contact_name: "Ada \"O'Connor\"",
  first_name: "Ada <Admin>",
  email: "ada@example.com",
};

test("HTML mode escapes personalized placeholders in body but keeps subject plain", () => {
  const inlineId = randomUUID();
  const body = `<style>@media (max-width:600px){.box{width:100%}}</style><p>Hi {{first_name}} at {{company}}</p>${buildInlineImgTag({ id: inlineId, name: "demo.gif" })}`;
  const result = resolvePreview(
    {
      requestId: randomUUID(),
      leadIds: ["lead_A"],
      subject: "Hello {{company}}",
      body,
      isHtml: true,
      inlineAttachmentIds: [inlineId],
    },
    [lead],
    new Set(),
  );
  assert.equal(result.recipients[0].rendered_subject, "Hello AT&T <Labs>");
  assert.match(result.recipients[0].rendered_body, /Hi Ada &lt;Admin&gt; at AT&amp;T &lt;Labs&gt;/);
  assert.match(result.recipients[0].rendered_body, new RegExp(inlineCidUrl(inlineId)));
});

test("HTML validation blocks scripts, event handlers, dangerous URLs, and unknown CIDs", () => {
  const owned = randomUUID();
  const other = randomUUID();
  for (const bad of [
    "<script>alert(1)</script><p>Hi</p>",
    "<iframe src='https://evil.example'></iframe>",
    "<svg onload='alert(1)'><circle r='5'/></svg>",
    "<img src='https://example.com/a.gif' onerror='alert(1)'>",
    "<a href='javascript:alert(1)'>Click</a>",
    "<a href='&#106;avascript:alert(1)'>Click</a>",
    "<a href='data:text/html,<script>alert(1)</script>'>Click</a>",
    "<meta http-equiv='refresh' content='0;url=https://evil.example'>",
    "<form action='https://evil.example'><input></form>",
    `<img src='cid:media-${other}'>`,
    "<img src='cid:arbitrary'>",
  ]) {
    assert.throws(() => validateHtmlEmail(bad, [owned]), Error, `Expected rejection for: ${bad}`);
  }
  assert.deepEqual(validateHtmlEmail(`<p>Safe</p><svg width="10" height="10"><circle r="4"/></svg><img src="cid:media-${owned}">`, [owned]), [owned]);
});

test("HTML message editing allows CSS media queries while rejecting template placeholders", () => {
  const inlineId = randomUUID();
  assert.doesNotThrow(() =>
    validateMessage(
      "Updated subject",
      `<style>@media (max-width:600px){.a{color:red}}</style><p>Hello Ada</p><img src="cid:media-${inlineId}">`,
      true,
      [inlineId],
    ),
  );
  assert.throws(() => validateMessage("Subject", "<p>Hi {{first_name}}</p>", true, []), /placeholders/);
  assert.throws(() => validateMessage("Subject", `<img src="cid:media-${randomUUID()}">`, true, [inlineId]), /cid:/);
});

test("requestSchema enforces HTML mode, inline attachment isolation, and body length bounds", () => {
  const fileId = randomUUID();
  const base = {
    requestId: randomUUID(),
    leadIds: ["lead_A"],
    subject: "Hello",
    body: "<p>Hi</p>",
  };
  assert.equal(requestSchema.safeParse({ ...base, isHtml: false, inlineAttachmentIds: [fileId] }).success, false);
  assert.equal(requestSchema.safeParse({ ...base, isHtml: true, attachmentIds: [fileId], inlineAttachmentIds: [fileId] }).success, false);
  assert.equal(requestSchema.safeParse({ ...base, isHtml: false, body: "x".repeat(100_001) }).success, false);
  assert.equal(requestSchema.safeParse({ ...base, isHtml: true, body: `<p>${"x".repeat(150_000)}</p>` }).success, true);
  assert.equal(requestSchema.safeParse({ ...base, isHtml: true, inlineAttachmentIds: [fileId] }).success, true);
});

test("compatibility analyzer warns on SVG, CSS animations, video, data URIs, HTTP images, and >100 KB HTML", () => {
  const svgId = randomUUID();
  const warnings = analyzeHtmlCompatibility(
    `<style>@keyframes spin{to{transform:rotate(360deg)}}</style><svg><circle r="5"/></svg><video></video><img src="data:image/png;base64,AA=="><img src="http://example.com/a.gif"><img src="cid:media-${svgId}">${"a".repeat(101_000)}`,
    [{ id: svgId, name: "logo.svg", content_type: "image/svg+xml" }],
  );
  const codes = new Set(warnings.map(w => w.code));
  assert.deepEqual(
    [...codes].sort(),
    ["css_animation", "data_uri", "gmail_clip", "insecure_http", "media_tag", "svg"],
  );

  const gifId = randomUUID();
  const cleanWarnings = analyzeHtmlCompatibility(
    `<p>Hi</p><img src="cid:media-${gifId}"><img src="https://cdn.example.com/hero.gif">`,
    [{ id: gifId, name: "anim.gif", content_type: "image/gif" }],
  );
  assert.deepEqual(cleanWarnings, []);
});

test("gradient warning distinguishes missing fallbacks and Outlook simulation strips gradients, SVG, and animations", () => {
  const noFallback = `<td style="background:linear-gradient(135deg,#163832 0%,#1f5148 100%);color:#ffffff;">Hello</td>`;
  const noFallbackWarn = analyzeHtmlCompatibility(noFallback).find(w => w.code === "css_gradient");
  assert.ok(noFallbackWarn);
  assert.match(noFallbackWarn.message, /background: shorthand/);

  const withFallback = `<td bgcolor="#163832" style="background-color:#163832;background-image:linear-gradient(135deg,#163832 0%,#1f5148 100%);color:#ffffff;">Hello</td>`;
  const withFallbackWarn = analyzeHtmlCompatibility(withFallback).find(w => w.code === "css_gradient");
  assert.ok(withFallbackWarn);
  assert.match(withFallbackWarn.message, /Outlook-safe preview/);

  const gifId = randomUUID();
  const simulated = simulateOutlookHtml(
    `<style>@keyframes twinkle { 0% { opacity: 0.3; } 100% { opacity: 1; } } .star { animation: twinkle 2s infinite; color: gold; }</style>` +
      noFallback +
      withFallback +
      `<svg><circle r="5"/></svg><img src="cid:media-${gifId}"><img src="data:image/png;base64,AA==">`,
  );
  assert.doesNotMatch(simulated, /linear-gradient/i);
  assert.doesNotMatch(simulated, /@keyframes/i);
  assert.doesNotMatch(simulated, /animation:/i);
  assert.doesNotMatch(simulated, /<svg/i);
  assert.doesNotMatch(simulated, /data:image\/png/i);
  // Preserves solid bgcolor/background-color fallback, regular CSS colors, and inline CID images.
  assert.match(simulated, /bgcolor="#163832"/i);
  assert.match(simulated, /background-color:#163832/i);
  assert.match(simulated, /color:\s*gold/i);
  assert.match(simulated, new RegExp(`cid:media-${gifId}`, "i"));
});

test("supports HTML bodies up to 1 MB and extracts/deduplicates base64 images to CID references", () => {
  const largeHtml = `<p>${"a".repeat(600_000)}</p>`;
  assert.equal(
    requestSchema.safeParse({
      requestId: randomUUID(),
      leadIds: ["lead_A"],
      subject: "Large HTML",
      body: largeHtml,
      isHtml: true,
    }).success,
    true,
  );
  assert.equal(
    requestSchema.safeParse({
      requestId: randomUUID(),
      leadIds: ["lead_A"],
      subject: "Too Large HTML",
      body: `<p>${"a".repeat(1_000_050)}</p>`,
      isHtml: true,
    }).success,
    false,
  );

  const gifB64 = Buffer.from("GIF89a").toString("base64");
  const jpgB64 = Buffer.from([0xff, 0xd8, 0xff]).toString("base64");
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  let nextIdx = 0;
  const source =
    `<img src="data:image/gif;base64,${gifB64}">` +
    `<img src="data:image/gif;base64,${gifB64}">` +
    `<div style="background-image:url('data:image/jpg;base64,${jpgB64}')"></div>`;
  const { html, images } = extractBase64Images(source, () => ids[nextIdx++], ["embedded-1.gif"]);
  assert.equal(images.length, 2);
  assert.equal(images[0].name, "embedded-2.gif");
  assert.equal(images[0].contentType, "image/gif");
  assert.equal(Buffer.from(images[0].bytes).toString("ascii"), "GIF89a");
  assert.equal(images[1].name, "embedded-3.jpg");
  assert.equal(images[1].contentType, "image/jpeg");
  // Both duplicate GIF occurrences point to the same CID.
  assert.equal(html.match(/cid:media-11111111-1111-4111-8111-111111111111/g)?.length, 2);
  assert.equal(html.match(/cid:media-22222222-2222-4222-8222-222222222222/g)?.length, 1);
  assert.doesNotMatch(html, /data:image\//i);
});
