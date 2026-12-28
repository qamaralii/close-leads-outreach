import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

test("HTML campaigns and inline CID media enforce validation, draft transitions, dispatch, and cleanup", async t => {
  const db = new PGlite();
  const user = randomUUID();
  const other = randomUUID();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
      CREATE TABLE public.close_leads(close_lead_id text primary key);`);
    await db.query("INSERT INTO auth.users VALUES ($1),($2)", [user, other]);
    for (const file of [
      "202611100001_outreach_foundation.sql",
      "202611100002_outreach_send_gate.sql",
      "202611100003_app_preview.sql",
      "202611110006_draft_editing.sql",
      "202611110007_campaign_scheduling.sql",
      "202611110008_email_delivery.sql",
      "202611170011_html_inline_media.sql",
    ]) {
      await db.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), "utf8"));
    }
    await db.query("INSERT INTO outreach_members(user_id) VALUES ($1),($2)", [user, other]);
    await db.query(
      "INSERT INTO outlook_connections(user_id,composio_entity_id,composio_connected_account_id,mailbox_email) VALUES($1,'entity','account','sender@example.com')",
      [user],
    );
    await db.exec("INSERT INTO close_leads VALUES('lead_A'),('lead_B')");

    async function upload(owner: string, name: string, contentType: string, size = 1024) {
      const id = randomUUID();
      const args = [owner, id, name, size, contentType];
      await db.query("SELECT register_outreach_attachment($1,$2,$3,$4,$5)", args);
      await db.query("SELECT register_outreach_attachment($1,$2,$3,$4,$5,$6)", [...args, "b".repeat(64)]);
      return id;
    }

    const gif = await upload(user, "demo.gif", "image/gif", 4096);
    const svg = await upload(user, "diagram.svg", "image/svg+xml", 2048);
    const pdf = await upload(user, "deck.pdf", "application/pdf", 8192);
    const foreignGif = await upload(other, "other.gif", "image/gif", 512);

    const makeRequest = (overrides: Record<string, unknown> = {}) => ({
      requestId: randomUUID(),
      leadIds: ["lead_A", "lead_B"],
      subject: "Hello",
      body: `<p>Hi</p><img src="cid:media-${gif}">`,
      isHtml: true,
      cc: [],
      attachmentIds: [pdf],
      inlineAttachmentIds: [gif, svg],
      ...overrides,
    });

    const makeRecipients = (bodyA: string, bodyB: string) => [
      { close_lead_id: "lead_A", recipient_email: "a@example.com", rendered_subject: "Hello", rendered_body: bodyA },
      { close_lead_id: "lead_B", recipient_email: "b@example.com", rendered_subject: "Hello", rendered_body: bodyB },
    ];

    async function createCampaign(req = makeRequest(), recipients = makeRecipients(`<p>A</p><img src="cid:media-${gif}">`, `<p>B</p><img src="cid:media-${gif}"><img src="cid:media-${svg}">`)) {
      const id = (
        await db.query<{ id: string }>(
          "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),$3,$4,$5,$6,'[]') AS id",
          [user, req.requestId, req.subject, req.body, JSON.stringify(recipients), JSON.stringify(req)],
        )
      ).rows[0].id;
      const rows = (
        await db.query<{ id: string; recipient_email: string }>(
          "SELECT id, recipient_email FROM campaign_recipients WHERE campaign_id=$1 ORDER BY recipient_email",
          [id],
        )
      ).rows;
      return { id, r: rows.map(row => row.id) };
    }

    await t.test("validates inline media types, ownership, overlap, combined limits, and plain-text guard", async () => {
      await assert.rejects(createCampaign(makeRequest({ inlineAttachmentIds: [pdf], attachmentIds: [] })), /Inline visual must be GIF/);
      await assert.rejects(createCampaign(makeRequest({ inlineAttachmentIds: [foreignGif] })), /not owned/);
      await assert.rejects(createCampaign(makeRequest({ attachmentIds: [gif], inlineAttachmentIds: [gif] })), /duplicate attachment/);
      await assert.rejects(createCampaign(makeRequest({ isHtml: false, inlineAttachmentIds: [gif] })), /require HTML mode/);
      const dupName = await upload(user, "DEMO.GIF", "image/gif", 100);
      await assert.rejects(createCampaign(makeRequest({ attachmentIds: [dupName], inlineAttachmentIds: [gif] })), /distinct/);
      const huge = await upload(user, "huge.pdf", "application/pdf", 25_000_000);
      await assert.rejects(createCampaign(makeRequest({ attachmentIds: [huge], inlineAttachmentIds: [gif] })), /25 MB/);
    });

    await t.test("draft mode toggle resets customized recipients and preserves linked inline uploads from cleanup", async () => {
      const { id, r } = await createCampaign();
      await db.query("SELECT edit_outreach_draft($1,$2,1,$3)", [
        user,
        id,
        JSON.stringify({
          operation: "message",
          editId: randomUUID(),
          recipientId: r[0],
          subject: "Custom HTML",
          body: `<p>Custom</p><img src="cid:media-${gif}">`,
        }),
      ]);
      // Editing in HTML mode preserves customized recipient.
      await db.query("SELECT edit_outreach_draft($1,$2,2,$3)", [
        user,
        id,
        JSON.stringify({
          operation: "campaign",
          editId: randomUUID(),
          request: makeRequest({ subject: "Updated HTML" }),
          recipients: makeRecipients(`<p>Updated A</p><img src="cid:media-${gif}">`, `<p>Updated B</p><img src="cid:media-${gif}">`),
          exclusions: [],
        }),
      ]);
      let rowA = (await db.query<{ rendered_subject: string; customized: boolean }>("SELECT rendered_subject, customized FROM campaign_recipients WHERE id=$1", [r[0]])).rows[0];
      assert.deepEqual(rowA, { rendered_subject: "Custom HTML", customized: true });

      // Switching HTML -> Plain text resets customized recipient.
      await db.query("SELECT edit_outreach_draft($1,$2,3,$3)", [
        user,
        id,
        JSON.stringify({
          operation: "campaign",
          editId: randomUUID(),
          request: makeRequest({ isHtml: false, body: "Plain body", inlineAttachmentIds: [] }),
          recipients: makeRecipients("Plain A", "Plain B"),
          exclusions: [],
        }),
      ]);
      rowA = (await db.query<{ rendered_subject: string; customized: boolean }>("SELECT rendered_subject, customized FROM campaign_recipients WHERE id=$1", [r[0]])).rows[0];
      assert.deepEqual(rowA, { rendered_subject: "Hello", customized: false });

      // Linked inline attachment is marked ever_linked and skipped by cleanup.
      await db.query("UPDATE outreach_attachments SET created_at = now() - interval '2 days' WHERE id = $1", [gif]);
      const collected = (await db.query<{ id: string }>("SELECT id FROM collect_outreach_uploads()")).rows.map(row => row.id);
      assert.equal(collected.includes(gif), false);
    });

    await t.test("prepare_outreach_delivery filters inline attachments per recipient and legacy gate blocks HTML", async () => {
      const { id, r } = await createCampaign();
      await db.query("SELECT confirm_outreach_revision($1,$2,1)", [user, id]);
      // Immutable once submitted.
      await assert.rejects(db.query("UPDATE campaigns SET inline_attachment_ids='{}' WHERE id=$1", [id]), /immutable/);

      const claimA = (await db.query<{ attempt_id: string; claim_token: string }>("SELECT attempt_id, claim_token FROM claim_outreach_recipient($1,$2,$3)", [user, id, r[0]])).rows[0];
      const prepA = (await db.query<{ job: { is_html: boolean; attachments: { id: string }[]; inline_attachments: { id: string; is_inline: boolean; content_id: string }[] } }>("SELECT prepare_outreach_delivery($1,$2,$3) AS job", [user, claimA.attempt_id, claimA.claim_token])).rows[0].job;
      assert.equal(prepA.is_html, true);
      assert.deepEqual(prepA.attachments.map(a => a.id), [pdf]);
      // Recipient A only references gif, not svg.
      assert.deepEqual(prepA.inline_attachments.map(a => ({ id: a.id, is_inline: a.is_inline, content_id: a.content_id })), [
        { id: gif, is_inline: true, content_id: `media-${gif}` },
      ]);

      // Legacy send gate refuses HTML campaign.
      await assert.rejects(db.query("SELECT begin_outreach_send($1,$2,$3)", [user, claimA.attempt_id, claimA.claim_token]), /Updated delivery worker required/);

      // Modern dispatch gate authorizes HTML delivery once.
      const gateA = (await db.query<{ gate: { authorized: boolean; is_html: boolean } }>("SELECT dispatch_outreach_delivery($1,$2,$3) AS gate", [user, claimA.attempt_id, claimA.claim_token])).rows[0].gate;
      assert.equal(gateA.authorized, true);
      assert.equal(gateA.is_html, true);

      // Recipient B references both gif and svg.
      const claimB = (await db.query<{ attempt_id: string; claim_token: string }>("SELECT attempt_id, claim_token FROM claim_outreach_recipient($1,$2,$3)", [user, id, r[1]])).rows[0];
      const prepB = (await db.query<{ job: { inline_attachments: { id: string }[] } }>("SELECT prepare_outreach_delivery($1,$2,$3) AS job", [user, claimB.attempt_id, claimB.claim_token])).rows[0].job;
      assert.deepEqual(prepB.inline_attachments.map(a => a.id), [gif, svg]);
    });
  } finally {
    await db.close();
  }
});
