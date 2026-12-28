import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { requestSchema, resolvePreview, validateMessage, type Lead } from "../lib/preview";
import { analyzeHtmlCompatibility, buildInlineImgTag, inlineCidUrl, validateHtmlEmail } from "../lib/html-email";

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
