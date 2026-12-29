import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration 017 supports autosaved 0-recipient duplicate drafts, strict draft-only deletion, and combined submitted campaign", async t => {
  const db = new PGlite();
  const alice = randomUUID();
  const bob = randomUUID();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.user_id',true),'')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE public.close_leads(
        close_lead_id text primary key,
        company_name text,
        company_url text,
        contact_name text,
        first_name text,
        last_name text,
        contact_title text,
        email text,
        lead_status text,
        industry text,
        source_data jsonb NOT NULL DEFAULT '{}',
        last_synced_at timestamptz
      );`);
    await db.query("INSERT INTO auth.users VALUES($1),($2)", [alice, bob]);
    for (const file of [
      "202611100001_outreach_foundation.sql",
      "202611100002_outreach_send_gate.sql",
      "202611100003_app_preview.sql",
      "202611100005_contact_sorting.sql",
      "202611110006_draft_editing.sql",
      "202611110007_campaign_scheduling.sql",
      "202611110008_email_delivery.sql",
      "202611160010_close_lead_sync.sql",
      "202611170011_html_inline_media.sql",
      "202611180012_multi_contact_emails.sql",
      "202611190013_team_admin_roles.sql",
      "202611200014_close_filter_fields.sql",
      "202611210015_campaign_duplication.sql",
      "202611210016_prior_sent_only_filter.sql",
      "202611220017_draft_autosave_and_delete.sql",
    ]) {
      await db.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), "utf8"));
    }

    await db.query("INSERT INTO outreach_members(user_id,is_active) VALUES($1,true),($2,true)", [alice, bob]);
    await db.query(
      `INSERT INTO outlook_connections(user_id,composio_entity_id,composio_connected_account_id,mailbox_email)
       VALUES($1,'ent_a','acc_a','alice@example.com'),($2,'ent_b','acc_b','bob@example.com')`,
      [alice, bob],
    );
    for (const [id, name, email] of [
      ["lead_1", "One", "one@acme.example"],
      ["lead_2", "Two", "two@acme.example"],
    ]) {
      await db.query(
        `INSERT INTO close_leads(close_lead_id,company_name,contact_name,first_name,email,source_data)
         VALUES($1,'Acme',$2,$2,$3,$4)`,
        [id, name, email, JSON.stringify({ id, date_created: "2026-02-01T00:00:00Z" })],
      );
      await db.query(
        `INSERT INTO close_contact_emails(contact_key,close_lead_id,close_contact_id,contact_name,first_name,email,is_primary_contact)
         VALUES(public.close_contact_email_key($1,$1,$3),$1,$1,$2,$2,$3,true)`,
        [id, name, email],
      );
    }

    // Create a submitted campaign for Alice
    const originalId = (
      await db.query<{ id: string }>(
        "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),'New Year','<p>Hi</p>',$3,$4,'[]') AS id",
        [
          alice,
          randomUUID(),
          JSON.stringify([{ close_lead_id: "lead_1", recipient_email: "one@acme.example", rendered_subject: "New Year", rendered_body: "<p>Hi</p>" }]),
          JSON.stringify({ requestId: randomUUID(), leadIds: ["lead_1"], isHtml: true, subject: "New Year", body: "<p>Hi</p>" }),
        ],
      )
    ).rows[0].id;
    await db.query("SELECT confirm_outreach_revision($1,$2,1)", [alice, originalId]);

    let dupId = "";

    await t.test("duplicate_outreach_campaign autosaves a 0-recipient draft that cannot be sent until recipients are added", async () => {
      const reqId = randomUUID();
      dupId = (await db.query<{ id: string }>("SELECT duplicate_outreach_campaign($1,$2,$3) AS id", [alice, originalId, reqId])).rows[0].id;
      // Idempotent replay returns same draft ID
      const replay = (await db.query<{ id: string }>("SELECT duplicate_outreach_campaign($1,$2,$3) AS id", [alice, originalId, reqId])).rows[0].id;
      assert.equal(replay, dupId);

      const row = (
        await db.query<{ status: string; expected_recipient_count: number; source_campaign_id: string; is_html: boolean; preview_ready_at: string | null }>(
          "SELECT status, expected_recipient_count, source_campaign_id, is_html, preview_ready_at FROM campaigns WHERE id=$1",
          [dupId],
        )
      ).rows[0];
      assert.deepEqual(row, {
        status: "draft",
        expected_recipient_count: 0,
        source_campaign_id: originalId,
        is_html: true,
        preview_ready_at: null,
      });

      // Cannot confirm or schedule a 0-recipient draft
      await assert.rejects(db.query("SELECT confirm_outreach_revision($1,$2,1)", [alice, dupId]));
      await assert.rejects(
        db.query("SELECT manage_outreach_schedule($1,$2,1,$3,'schedule',now() + interval '1 hour','UTC')", [alice, dupId, randomUUID()]),
      );

      // Editing the autosaved draft to add recipients makes it ready
      await db.query("SELECT edit_outreach_draft($1,$2,1,$3)", [
        alice,
        dupId,
        JSON.stringify({
          operation: "campaign",
          editId: randomUUID(),
          request: { requestId: reqId, leadIds: ["lead_2"], sourceCampaignId: originalId, excludePriorSent: true, isHtml: true, subject: "New Year v2", body: "<p>Hi Two</p>" },
          recipients: [{ close_lead_id: "lead_2", recipient_email: "two@acme.example", rendered_subject: "New Year v2", rendered_body: "<p>Hi Two</p>" }],
          exclusions: [],
        }),
      ]);
      const updated = (
        await db.query<{ expected_recipient_count: number; preview_ready_at: string | null }>(
          "SELECT expected_recipient_count, preview_ready_at FROM campaigns WHERE id=$1",
          [dupId],
        )
      ).rows[0];
      assert.equal(updated.expected_recipient_count, 1);
      assert.ok(updated.preview_ready_at);
    });

    await t.test("delete_outreach_draft deletes owned drafts and strictly blocks submitted, scheduled, or other users' campaigns", async () => {
      // Bob cannot delete Alice's draft
      await assert.rejects(db.query("SELECT delete_outreach_draft($1,$2)", [bob, dupId]), /Campaign unavailable/);
      // Alice cannot delete her submitted campaign
      await assert.rejects(db.query("SELECT delete_outreach_draft($1,$2)", [alice, originalId]), /Only draft campaigns can be deleted/);

      // Schedule a draft, confirm deletion is blocked, withdraw back to draft, then delete succeeds
      await db.query("SELECT manage_outreach_schedule($1,$2,2,$3,'schedule',now() + interval '2 hours','UTC')", [alice, dupId, randomUUID()]);
      await assert.rejects(db.query("SELECT delete_outreach_draft($1,$2)", [alice, dupId]), /Only draft campaigns can be deleted/);
      await db.query("SELECT manage_outreach_schedule($1,$2,3,$3,'withdraw')", [alice, dupId, randomUUID()]);

      const deletedId = (await db.query<{ id: string }>("SELECT delete_outreach_draft($1,$2) AS id", [alice, dupId])).rows[0].id;
      assert.equal(deletedId, dupId);
      assert.equal((await db.query("SELECT id FROM campaigns WHERE id=$1", [dupId])).rows.length, 0);
      assert.equal((await db.query("SELECT id FROM campaign_recipients WHERE campaign_id=$1", [dupId])).rows.length, 0);
    });

    await t.test("idempotent Prinkan combined merge block deduplicates overlapping emails and creates a duplicatable submitted campaign", async () => {
      const p1 = "31877c36-1054-4491-8752-eddf0de69b8c";
      const p2 = "7aa3d097-7160-4b7d-860c-5ad565b21d81";
      const connId = (await db.query<{ id: string }>("SELECT id FROM outlook_connections WHERE user_id=$1", [alice])).rows[0].id;
      // Seed two submitted campaigns with exact IDs and an overlapping recipient (one@acme.example)
      await db.query(
        `INSERT INTO campaigns(id,created_by,request_id,sender_connection_id,sender_mailbox_snapshot,sender_entity_snapshot,sender_account_snapshot,subject_template,body_template,is_html,expected_recipient_count,preview_ready_at,status)
         VALUES($1,$3,'req-p1',$4,'alice@example.com','ent_a','acc_a','Wishing you 2027','<p>Hi</p>',true,2,now(),'draft'),
               ($2,$3,'req-p2',$4,'alice@example.com','ent_a','acc_a','Wishing you 2027','<p>Hi</p>',true,1,now(),'draft')`,
        [p1, p2, alice, connId],
      );
      await db.query(
        `INSERT INTO campaign_recipients(campaign_id,close_lead_id,recipient_email,rendered_subject,rendered_body,status,submitted_at)
         VALUES($1,'lead_1','one@acme.example','Wishing you 2027','<p>Hi One</p>','submitted',now()),
               ($1,'lead_2','two@acme.example','Wishing you 2027','<p>Hi Two</p>','submitted',now()),
               ($2,'lead_1','ONE@acme.example','Wishing you 2027','<p>Hi One Old</p>','submitted',now() - interval '1 hour')`,
        [p1, p2],
      );
      await db.query("UPDATE campaigns SET status='submitted', submitted_at=now() WHERE id IN ($1,$2)", [p1, p2]);

      // Run the DO block from migration 017 (re-running migration's DO block logic cleanly)
      const sql = await readFile(new URL("../../supabase/migrations/202611220017_draft_autosave_and_delete.sql", import.meta.url), "utf8");
      const doBlock = sql.slice(sql.indexOf("DO $$"), sql.lastIndexOf("END;\n$$;") + "END;\n$$;".length);
      await db.exec(doBlock);
      // Re-run to verify idempotency
      await db.exec(doBlock);

      const merged = (
        await db.query<{ id: string; status: string; expected_recipient_count: number }>(
          "SELECT id, status, expected_recipient_count FROM campaigns WHERE request_id='00000000-0000-4000-8000-202700000228'",
        )
      ).rows;
      assert.equal(merged.length, 1);
      assert.equal(merged[0].status, "submitted");
      assert.equal(merged[0].expected_recipient_count, 2);

      const recs = (
        await db.query<{ status: string; normalized_email: string }>(
          "SELECT status, normalized_email FROM campaign_recipients WHERE campaign_id=$1 ORDER BY normalized_email",
          [merged[0].id],
        )
      ).rows;
      assert.deepEqual(recs, [
        { status: "submitted", normalized_email: "one@acme.example" },
        { status: "submitted", normalized_email: "two@acme.example" },
      ]);

      // Duplicating the combined campaign works seamlessly
      const wave2 = (
        await db.query<{ id: string }>("SELECT duplicate_outreach_campaign($1,$2,$3) AS id", [alice, merged[0].id, randomUUID()])
      ).rows[0].id;
      assert.ok(wave2);
    });
  } finally {
    await db.close();
  }
});
