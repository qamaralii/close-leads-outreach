import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration 015 tracks chained campaign duplication lineage, filters sent/scheduled recipients, and enforces RLS", async t => {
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
      ["lead_3", "Three", "three@acme.example"],
      ["lead_4", "Four", "four@acme.example"],
      ["lead_5", "Five", "five@acme.example"],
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

    // Wave 1 (Alice): one@ submitted, two@ failed (eligible for retry!), three@ queued
    const wave1 = (
      await db.query<{ id: string }>(
        "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),'Wave 1','Hi',$3,$4,'[]') AS id",
        [
          alice,
          randomUUID(),
          JSON.stringify([
            { close_lead_id: "lead_1", recipient_email: "one@acme.example", rendered_subject: "Wave 1", rendered_body: "Hi" },
            { close_lead_id: "lead_2", recipient_email: "two@acme.example", rendered_subject: "Wave 1", rendered_body: "Hi" },
            { close_lead_id: "lead_3", recipient_email: "three@acme.example", rendered_subject: "Wave 1", rendered_body: "Hi" },
          ]),
          JSON.stringify({ requestId: randomUUID(), leadIds: ["lead_1", "lead_2", "lead_3"], subject: "Wave 1", body: "Hi" }),
        ],
      )
    ).rows[0].id;
    await db.query("SELECT confirm_outreach_revision($1,$2,1)", [alice, wave1]);
    await db.query(
      "UPDATE campaign_recipients SET status='submitted', submitted_at=now() WHERE campaign_id=$1 AND recipient_email='one@acme.example'",
      [wave1],
    );
    await db.query(
      "UPDATE campaign_recipients SET status='failed', error='bounce' WHERE campaign_id=$1 AND recipient_email='two@acme.example'",
      [wave1],
    );

    // Wave 2 (Alice, duplicated from Wave 1): four@ queued, five@ cancelled (eligible!)
    const wave2 = (
      await db.query<{ id: string }>(
        "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),'Wave 2','Hi again',$3,$4,'[]') AS id",
        [
          alice,
          randomUUID(),
          JSON.stringify([
            { close_lead_id: "lead_4", recipient_email: "four@acme.example", rendered_subject: "Wave 2", rendered_body: "Hi again" },
            { close_lead_id: "lead_5", recipient_email: "five@acme.example", rendered_subject: "Wave 2", rendered_body: "Hi again" },
          ]),
          JSON.stringify({
            requestId: randomUUID(),
            leadIds: ["lead_4", "lead_5"],
            sourceCampaignId: wave1,
            excludePriorSent: true,
            subject: "Wave 2",
            body: "Hi again",
          }),
        ],
      )
    ).rows[0].id;
    await db.query("SELECT confirm_outreach_revision($1,$2,1)", [alice, wave2]);
    await db.query(
      "UPDATE campaign_recipients SET status='cancelled' WHERE campaign_id=$1 AND recipient_email='five@acme.example'",
      [wave2],
    );

    await t.test("persists source_campaign_id and blocks cross-user source campaign linking", async () => {
      const saved = (await db.query<{ source_campaign_id: string | null }>("SELECT source_campaign_id FROM campaigns WHERE id=$1", [wave2])).rows[0];
      assert.equal(saved.source_campaign_id, wave1);

      await assert.rejects(
        db.query(
          "SELECT prepare_app_preview($1,$2,(SELECT id FROM outlook_connections WHERE user_id=$1),'Steal','Hi',$3,$4,'[]')",
          [
            bob,
            randomUUID(),
            JSON.stringify([{ close_lead_id: "lead_1", recipient_email: "one@acme.example", rendered_subject: "Steal", rendered_body: "Hi" }]),
            JSON.stringify({ requestId: randomUUID(), leadIds: ["lead_1"], sourceCampaignId: wave1, subject: "Steal", body: "Hi" }),
          ],
        ),
        /Source campaign unavailable/,
      );
    });

    await t.test("recursively walks Wave 1 + Wave 2 lineage, excludes sent/queued, keeps failed/cancelled, and respects RLS", async () => {
      await db.query("SELECT set_config('test.user_id',$1,false)", [alice]);
      await db.exec("SET ROLE authenticated");

      const summary = (
        await db.query<{ s: { chain_depth: number; prior_email_count: number; prior_emails: string[]; source_subject: string } }>(
          "SELECT public.get_campaign_lineage_summary($1) AS s",
          [wave2],
        )
      ).rows[0].s;

      assert.equal(summary.source_subject, "Wave 2");
      assert.equal(summary.chain_depth, 2);
      assert.equal(summary.prior_email_count, 3);
      assert.deepEqual(summary.prior_emails, ["four@acme.example", "one@acme.example", "three@acme.example"]);

      const remaining = (
        await db.query<{ email: string }>(
          "SELECT email FROM public.close_contact_directory_excluding_campaign($1) ORDER BY email",
          [wave2],
        )
      ).rows.map(r => r.email);
      // two@ failed in Wave 1 and five@ cancelled in Wave 2 -> both stay eligible!
      assert.deepEqual(remaining, ["five@acme.example", "two@acme.example"]);

      const onlyPrior = (
        await db.query<{ email: string }>(
          "SELECT email FROM public.close_contact_directory_only_campaign($1) ORDER BY email",
          [wave2],
        )
      ).rows.map(r => r.email);
      assert.deepEqual(onlyPrior, ["four@acme.example", "one@acme.example", "three@acme.example"]);

      // Bob cannot see Alice's lineage summary or prior emails via RLS
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('test.user_id',$1,false)", [bob]);
      await db.exec("SET ROLE authenticated");
      const bobSummary = (await db.query<{ s: unknown }>("SELECT public.get_campaign_lineage_summary($1) AS s", [wave2])).rows[0].s;
      assert.equal(bobSummary, null);
      const bobRemaining = (
        await db.query<{ email: string }>("SELECT email FROM public.close_contact_directory_excluding_campaign($1) ORDER BY email", [wave2])
      ).rows;
      assert.equal(bobRemaining.length, 5);
      const bobOnlyPrior = (
        await db.query<{ email: string }>("SELECT email FROM public.close_contact_directory_only_campaign($1) ORDER BY email", [wave2])
      ).rows;
      assert.equal(bobOnlyPrior.length, 0);

      await db.exec("RESET ROLE; SET ROLE anon");
      await assert.rejects(db.query("SELECT public.get_campaign_lineage_summary($1)", [wave2]), /permission denied/);
      await assert.rejects(db.query("SELECT * FROM public.close_contact_directory_only_campaign($1)", [wave2]), /permission denied/);
      await db.exec("RESET ROLE");
    });
  } finally {
    await db.close();
  }
});
