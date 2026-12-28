import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration 012 preserves existing leads/campaigns while supporting multi-contact per-email sync and outreach", async t => {
  const db = new PGlite();
  const user = randomUUID();
  const inactive = randomUUID();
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
    await db.query("INSERT INTO auth.users VALUES($1),($2)", [user, inactive]);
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
    ]) {
      await db.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), "utf8"));
    }
    await db.query("INSERT INTO outreach_members(user_id,is_active) VALUES($1,true),($2,false)", [user, inactive]);
    await db.query(
      "INSERT INTO outlook_connections(user_id,composio_entity_id,composio_connected_account_id,mailbox_email) VALUES($1,'entity','account','sender@example.com')",
      [user],
    );
    // Seed existing data BEFORE applying migration 012.
    await db.query(
      `INSERT INTO close_leads(close_lead_id,company_name,contact_name,first_name,email,source_data)
       VALUES('lead_Existing','Legacy Co','Old Primary','Old','old@legacy.example','{"id":"lead_Existing","date_created":"2026-01-10T10:00:00Z"}'),
             ('lead_Retained','Keep Co','Keep Person','Keep','keep@retain.example','{"id":"lead_Retained","date_created":"2026-01-12T10:00:00Z"}')`,
    );
    const existingCampaignId = (
      await db.query<{ id: string }>(
        "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),'Hello','Hi Old',$3,$4,'[]') AS id",
        [
          user,
          randomUUID(),
          JSON.stringify([{ close_lead_id: "lead_Existing", recipient_email: "old@legacy.example", rendered_subject: "Hello", rendered_body: "Hi Old" }]),
          JSON.stringify({ requestId: randomUUID(), leadIds: ["lead_Existing"], subject: "Hello", body: "Hi Old" }),
        ],
      )
    ).rows[0].id;
    await db.query("SELECT confirm_outreach_revision($1,$2,1)", [user, existingCampaignId]);

    // Apply migration 012 on top of live existing rows.
    await db.exec(await readFile(new URL("../../supabase/migrations/202611180012_multi_contact_emails.sql", import.meta.url), "utf8"));

    await t.test("backfills existing close_leads and leaves submitted campaigns untouched", async () => {
      const dir = (await db.query<{ close_lead_id: string; contact_key: string; email: string }>("SELECT close_lead_id, contact_key, email FROM close_contact_directory ORDER BY close_lead_id")).rows;
      assert.equal(dir.length, 2);
      assert.match(dir[0].contact_key, /^ce_[a-f0-9]{32}$/);
      assert.equal(dir[0].email, "old@legacy.example");
      const rec = (await db.query<{ status: string; recipient_email: string }>("SELECT status, recipient_email FROM campaign_recipients WHERE campaign_id=$1", [existingCampaignId])).rows[0];
      assert.deepEqual(rec, { status: "queued", recipient_email: "old@legacy.example" });
    });

    await t.test("JSON sync expands multiple contacts and emails per lead, refreshes stale rows, and retains absent leads", async () => {
      await db.query("SELECT start_close_lead_sync($1,$2)", [user, randomUUID()]);
      const claimed = (await db.query<{ j: { id: string; lease_token: string } }>("SELECT claim_close_lead_sync() AS j")).rows[0].j;
      await db.query("SELECT update_close_lead_sync($1,$2,'export',$3)", [claimed.id, claimed.lease_token, JSON.stringify({ export_id: "expo_Json1" })]);
      await db.query("SELECT update_close_lead_sync($1,$2,'download','{}')", [claimed.id, claimed.lease_token]);
      await db.query("SELECT update_close_lead_sync($1,$2,'prepared',$3)", [claimed.id, claimed.lease_token, JSON.stringify({ total_rows: 1, csv_sha256: "c".repeat(64) })]);

      const syncedLead = {
        close_lead_id: "lead_Existing",
        company_name: "Legacy Co Updated",
        company_url: "https://legacy.example",
        contact_name: "Ada Lovelace",
        first_name: "Ada",
        last_name: "Lovelace",
        contact_title: "CTO",
        email: "ada@legacy.example",
        lead_status: "Active",
        industry: "Software",
        source_data: { id: "lead_Existing", date_created: "2026-01-10T10:00:00Z" },
        contacts: [
          { close_contact_id: "cont_1", contact_name: "Ada Lovelace", first_name: "Ada", last_name: "Lovelace", contact_title: "CTO", email: "ada@legacy.example", email_type: "office", is_primary_contact: true },
          { close_contact_id: "cont_1", contact_name: "Ada Lovelace", first_name: "Ada", last_name: "Lovelace", contact_title: "CTO", email: "ada.alt@legacy.example", email_type: "other", is_primary_contact: true },
          { close_contact_id: "cont_2", contact_name: "Bob Smith", first_name: "Bob", last_name: "Smith", contact_title: "VP", email: "bob@legacy.example", email_type: "direct", is_primary_contact: false },
        ],
      };
      await db.query("SELECT import_close_lead_batch($1,$2,0,$3)", [claimed.id, claimed.lease_token, JSON.stringify([syncedLead])]);
      await db.query("SELECT update_close_lead_sync($1,$2,'complete','{}')", [claimed.id, claimed.lease_token]);

      const legacyRows = (await db.query<{ contact_key: string; close_contact_id: string; email: string; company_name: string }>(
        "SELECT contact_key, close_contact_id, email, company_name FROM close_contact_directory WHERE close_lead_id='lead_Existing' ORDER BY email",
      )).rows;
      assert.deepEqual(
        legacyRows.map(r => [r.close_contact_id, r.email, r.company_name]),
        [
          ["cont_1", "ada.alt@legacy.example", "Legacy Co Updated"],
          ["cont_1", "ada@legacy.example", "Legacy Co Updated"],
          ["cont_2", "bob@legacy.example", "Legacy Co Updated"],
        ],
      );
      // Absent lead_Retained is preserved in both close_leads and close_contact_directory.
      const retained = (await db.query("SELECT email FROM close_contact_directory WHERE close_lead_id='lead_Retained'")).rows;
      assert.equal(retained.length, 1);
      // Existing submitted campaign snapshot is untouched!
      const oldRec = (await db.query<{ recipient_email: string; rendered_body: string }>("SELECT recipient_email, rendered_body FROM campaign_recipients WHERE campaign_id=$1", [existingCampaignId])).rows[0];
      assert.deepEqual(oldRec, { recipient_email: "old@legacy.example", rendered_body: "Hi Old" });
    });

    await t.test("allows multiple contacts and emails from the same company in one campaign while preserving per-email overrides and RLS", async () => {
      const rows = (await db.query<{ contact_key: string; close_contact_id: string; email: string; first_name: string }>(
        "SELECT contact_key, close_contact_id, email, first_name FROM close_contact_directory WHERE close_lead_id='lead_Existing' ORDER BY email",
      )).rows;
      const recipients = rows.map(r => ({
        close_lead_id: "lead_Existing",
        close_contact_id: r.close_contact_id,
        contact_key: r.contact_key,
        recipient_email: r.email,
        recipient_name: r.first_name,
        company_name: "Legacy Co Updated",
        rendered_subject: "Hello Legacy Co Updated",
        rendered_body: `Hi ${r.first_name}`,
      }));
      const campaignId = (
        await db.query<{ id: string }>(
          "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),'Hello {{company}}','Hi {{first_name}}',$3,$4,'[]') AS id",
          [
            user,
            randomUUID(),
            JSON.stringify(recipients),
            JSON.stringify({ requestId: randomUUID(), leadIds: rows.map(r => r.contact_key), subject: "Hello {{company}}", body: "Hi {{first_name}}" }),
          ],
        )
      ).rows[0].id;
      const saved = (await db.query<{ id: string; recipient_email: string }>("SELECT id, recipient_email FROM campaign_recipients WHERE campaign_id=$1 ORDER BY recipient_email", [campaignId])).rows;
      assert.equal(saved.length, 3);

      // Customize Bob's message, then edit campaign to drop ada.alt while keeping ada & bob.
      const bob = saved.find(r => r.recipient_email === "bob@legacy.example")!;
      await db.query("SELECT edit_outreach_draft($1,$2,1,$3)", [
        user,
        campaignId,
        JSON.stringify({ operation: "message", editId: randomUUID(), recipientId: bob.id, subject: "Custom for Bob", body: "Hey Bob directly!" }),
      ]);
      const kept = recipients.filter(r => r.recipient_email !== "ada.alt@legacy.example").map(r => ({ ...r, rendered_body: `Updated ${r.rendered_body}` }));
      await db.query("SELECT edit_outreach_draft($1,$2,2,$3)", [
        user,
        campaignId,
        JSON.stringify({
          operation: "campaign",
          editId: randomUUID(),
          request: { requestId: randomUUID(), leadIds: kept.map(r => r.contact_key), subject: "Updated", body: "Updated" },
          recipients: kept,
          exclusions: [],
        }),
      ]);
      const after = (await db.query<{ recipient_email: string; rendered_body: string; customized: boolean }>(
        "SELECT recipient_email, rendered_body, customized FROM campaign_recipients WHERE campaign_id=$1 ORDER BY recipient_email",
        [campaignId],
      )).rows;
      assert.deepEqual(after, [
        { recipient_email: "ada@legacy.example", rendered_body: "Updated Hi Ada", customized: false },
        { recipient_email: "bob@legacy.example", rendered_body: "Hey Bob directly!", customized: true },
      ]);

      // RLS check: active member reads directory, inactive/anon blocked.
      await db.query("SELECT set_config('test.user_id',$1,false)", [user]);
      await db.exec("SET ROLE authenticated");
      assert.equal((await db.query("SELECT contact_key FROM close_contact_directory")).rows.length, 4);
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('test.user_id',$1,false)", [inactive]);
      await db.exec("SET ROLE authenticated");
      assert.equal((await db.query("SELECT contact_key FROM close_contact_directory")).rows.length, 0);
      await db.exec("RESET ROLE; SET ROLE anon");
      await assert.rejects(db.query("SELECT * FROM close_contact_directory"), /permission denied/);
      await db.exec("RESET ROLE");
    });
  } finally {
    await db.close();
  }
});
