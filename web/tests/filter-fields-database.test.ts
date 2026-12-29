import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration 014 backfills Close filter fields, exposes facets RPC with RLS, and persists expanded sync batches", async t => {
  const db = new PGlite();
  const member = randomUUID();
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
    await db.query("INSERT INTO auth.users VALUES($1),($2)", [member, inactive]);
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
    ]) {
      await db.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), "utf8"));
    }
    await db.query("INSERT INTO outreach_members(user_id,is_active) VALUES($1,true),($2,false)", [member, inactive]);

    // Seed pre-014 leads & contact rows simulating live data before migration 014.
    const richSource = {
      id: "lead_Rich",
      name: "Acme AI",
      url: "https://acme.example",
      html_url: "https://app.close.com/lead/lead_Rich/",
      description: "Strategic data prospect",
      status_label: "HOT",
      created_by_name: "Prinkan Pal",
      updated_by_name: "Meghana N",
      date_created: "2026-02-01T10:00:00Z",
      custom: {
        Industry: "Software",
        "Referral Source": "Stotio",
        Job_Function: "Information Technology",
        Seniority_Level: "CXO",
      },
      addresses: [{ country: "US", city: "Austin", state: "TX" }],
      opportunities: [
        { id: "opp_1", status_type: "lost", status_label: "Lost", user_name: "Meghana N", date_updated: "2026-02-02T00:00:00Z" },
        { id: "opp_2", status_type: "active", status_label: "Proposal Sent (70%)", user_name: "Meghana N", date_updated: "2026-02-05T00:00:00Z" },
      ],
      contacts: [
        {
          id: "cont_1",
          name: "Ada Lovelace",
          first_name: "Ada",
          last_name: "Lovelace",
          title: "CTO",
          date_created: "2026-02-01T10:00:00Z",
          date_updated: "2026-02-03T10:00:00Z",
          emails: [
            { email: "ada@acme.example", type: "office", is_unsubscribed: false },
            { email: "ada.old@acme.example", type: "work", is_unsubscribed: true },
          ],
          phones: [{ phone: "+15125550100", phone_formatted: "+1 512-555-0100", type: "office", country: "US" }],
          urls: [{ url: "https://www.linkedin.com/in/adalovelace", type: "url" }],
        },
        {
          id: "cont_2",
          name: "Bob Stone",
          first_name: "Bob",
          last_name: "Stone",
          title: "VP Data",
          emails: [{ email: "bob@acme.example", type: "work", is_unsubscribed: false }],
          phones: [],
          urls: [],
        },
      ],
    };

    await db.query(
      `INSERT INTO close_leads(close_lead_id,company_name,company_url,contact_name,first_name,last_name,contact_title,email,lead_status,industry,source_data)
       VALUES('lead_Rich','Acme AI','https://acme.example','Ada Lovelace','Ada','Lovelace','CTO','ada@acme.example','HOT','Software',$1),
             ('lead_Plain','Plain Co',NULL,'Sam Lee','Sam','Lee',NULL,'sam@plain.example','Potential',NULL,$2)`,
      [
        JSON.stringify(richSource),
        JSON.stringify({ id: "lead_Plain", date_created: "2026-01-15T10:00:00Z", created_by_name: "Meghana N", status_label: "Potential" }),
      ],
    );
    await db.query(
      `INSERT INTO close_contact_emails(contact_key,close_lead_id,close_contact_id,contact_name,first_name,last_name,contact_title,email,email_type,is_primary_contact)
       VALUES(public.close_contact_email_key('lead_Rich','cont_1','ada@acme.example'),'lead_Rich','cont_1','Ada Lovelace','Ada','Lovelace','CTO','ada@acme.example','office',true),
             (public.close_contact_email_key('lead_Rich','cont_1','ada.old@acme.example'),'lead_Rich','cont_1','Ada Lovelace','Ada','Lovelace','CTO','ada.old@acme.example','work',true),
             (public.close_contact_email_key('lead_Rich','cont_2','bob@acme.example'),'lead_Rich','cont_2','Bob Stone','Bob','Stone','VP Data','bob@acme.example','work',false),
             (public.close_contact_email_key('lead_Plain','lead_Plain','sam@plain.example'),'lead_Plain','lead_Plain','Sam Lee','Sam','Lee',NULL,'sam@plain.example',NULL,true)`,
    );

    // Apply migration 014.
    await db.exec(await readFile(new URL("../../supabase/migrations/202611200014_close_filter_fields.sql", import.meta.url), "utf8"));

    await t.test("backfills lead and per-contact fields cleanly from source_data", async () => {
      const rows = (
        await db.query<{
          email: string;
          last_name: string | null;
          is_unsubscribed: boolean;
          has_phone: boolean;
          primary_phone: string | null;
          linkedin_url: string | null;
          lead_status: string | null;
          referral_source: string | null;
          job_function: string | null;
          seniority_level: string | null;
          country: string | null;
          city: string | null;
          has_opportunity: boolean;
          opportunity_count: number;
          active_opportunity_stage: string | null;
          opportunity_stages: string[];
          owners: string[];
        }>(
          `SELECT email, last_name, is_unsubscribed, has_phone, primary_phone, linkedin_url,
                  lead_status, referral_source, job_function, seniority_level, country, city,
                  has_opportunity, opportunity_count, active_opportunity_stage, opportunity_stages, owners
           FROM close_contact_directory ORDER BY email`,
        )
      ).rows;

      const adaOld = rows.find(r => r.email === "ada.old@acme.example")!;
      assert.equal(adaOld.is_unsubscribed, true);
      assert.equal(adaOld.has_phone, true);
      assert.equal(adaOld.primary_phone, "+1 512-555-0100");
      assert.equal(adaOld.linkedin_url, "https://www.linkedin.com/in/adalovelace");

      const ada = rows.find(r => r.email === "ada@acme.example")!;
      assert.equal(ada.is_unsubscribed, false);
      assert.equal(ada.last_name, "Lovelace");
      assert.equal(ada.lead_status, "HOT");
      assert.equal(ada.referral_source, "Stotio");
      assert.equal(ada.job_function, "Information Technology");
      assert.equal(ada.seniority_level, "CXO");
      assert.equal(ada.country, "US");
      assert.equal(ada.city, "Austin");
      assert.equal(ada.has_opportunity, true);
      assert.equal(ada.opportunity_count, 2);
      assert.equal(ada.active_opportunity_stage, "Proposal Sent (70%)");
      assert.deepEqual(ada.opportunity_stages, ["Lost", "Proposal Sent (70%)"]);
      assert.deepEqual(ada.owners, ["Meghana N", "Prinkan Pal"]);

      const bob = rows.find(r => r.email === "bob@acme.example")!;
      assert.equal(bob.has_phone, false);
      assert.equal(bob.linkedin_url, null);
      assert.equal(bob.is_unsubscribed, false);
    });

    await t.test("get_close_directory_facets returns live distinct options and enforces RLS", async () => {
      await db.query("SELECT set_config('test.user_id',$1,false)", [member]);
      await db.exec("SET ROLE authenticated");
      const facets = (await db.query<{ f: Record<string, string[]> }>("SELECT public.get_close_directory_facets() AS f")).rows[0].f;
      assert.deepEqual(facets.lead_statuses, ["HOT", "Potential"]);
      assert.deepEqual(facets.opportunity_stages, ["Lost", "Proposal Sent (70%)"]);
      assert.deepEqual(facets.opportunity_status_types, ["active", "lost"]);
      assert.deepEqual(facets.owners, ["Meghana N", "Prinkan Pal"]);
      assert.deepEqual(facets.referral_sources, ["Stotio"]);
      assert.deepEqual(facets.job_functions, ["Information Technology"]);
      assert.deepEqual(facets.seniority_levels, ["CXO"]);
      assert.deepEqual(facets.industries, ["Software"]);
      assert.deepEqual(facets.countries, ["US"]);

      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('test.user_id',$1,false)", [inactive]);
      await db.exec("SET ROLE authenticated");
      const emptyFacets = (await db.query<{ f: Record<string, string[]> }>("SELECT public.get_close_directory_facets() AS f")).rows[0].f;
      assert.deepEqual(emptyFacets.lead_statuses, []);
      assert.deepEqual(emptyFacets.owners, []);

      await db.exec("RESET ROLE; SET ROLE anon");
      await assert.rejects(db.query("SELECT public.get_close_directory_facets()"), /permission denied/);
      await db.exec("RESET ROLE");
    });

    await t.test("import_close_lead_batch stores expanded lead & contact fields on sync", async () => {
      await db.query("SELECT start_close_lead_sync($1,$2)", [member, randomUUID()]);
      const claimed = (await db.query<{ j: { id: string; lease_token: string } }>("SELECT claim_close_lead_sync() AS j")).rows[0].j;
      await db.query("SELECT update_close_lead_sync($1,$2,'export',$3)", [claimed.id, claimed.lease_token, JSON.stringify({ export_id: "expo_Sync14" })]);
      await db.query("SELECT update_close_lead_sync($1,$2,'download','{}')", [claimed.id, claimed.lease_token]);
      await db.query("SELECT update_close_lead_sync($1,$2,'prepared',$3)", [claimed.id, claimed.lease_token, JSON.stringify({ total_rows: 1, csv_sha256: "d".repeat(64) })]);

      const synced = {
        close_lead_id: "lead_New14",
        company_name: "Intugle Corp",
        company_url: "https://intugle.example",
        contact_name: "Priya Rao",
        first_name: "Priya",
        last_name: "Rao",
        contact_title: "Head of AI",
        email: "priya@intugle.example",
        lead_status: "Qualified",
        industry: "Analytics",
        created_by_name: "Prinkan Pal",
        updated_by_name: "Prinkan Pal",
        html_url: "https://app.close.com/lead/lead_New14/",
        description: "Inbound enterprise",
        referral_source: "INC42",
        job_function: "Management",
        seniority_level: "VP",
        country: "IN",
        city: "Bengaluru",
        state: "KA",
        has_opportunity: true,
        opportunity_count: 1,
        active_opportunity_stage: "NDA/POC (50%)",
        opportunity_stages: ["NDA/POC (50%)"],
        opportunity_status_types: ["active"],
        opportunity_owners: ["Prinkan Pal"],
        owners: ["Prinkan Pal"],
        source_data: { id: "lead_New14", date_created: "2026-03-01T10:00:00Z" },
        contacts: [
          {
            close_contact_id: "cont_New14",
            contact_name: "Priya Rao",
            first_name: "Priya",
            last_name: "Rao",
            contact_title: "Head of AI",
            email: "priya@intugle.example",
            email_type: "office",
            is_primary_contact: true,
            is_unsubscribed: true,
            has_phone: true,
            primary_phone: "+91 80 1234 5678",
            phones: [{ phone: "+918012345678", phone_formatted: "+91 80 1234 5678", type: "office", country: "IN" }],
            linkedin_url: "https://www.linkedin.com/in/priyarao",
            urls: [{ url: "https://www.linkedin.com/in/priyarao", type: "url" }],
            contact_created_at: "2026-03-01T10:00:00Z",
            contact_updated_at: "2026-03-02T10:00:00Z",
          },
        ],
      };

      await db.query("SELECT import_close_lead_batch($1,$2,0,$3)", [claimed.id, claimed.lease_token, JSON.stringify([synced])]);
      await db.query("SELECT update_close_lead_sync($1,$2,'complete','{}')", [claimed.id, claimed.lease_token]);

      const row = (
        await db.query<{
          referral_source: string;
          country: string;
          city: string;
          active_opportunity_stage: string;
          is_unsubscribed: boolean;
          primary_phone: string;
          linkedin_url: string;
        }>(
          `SELECT referral_source, country, city, active_opportunity_stage, is_unsubscribed, primary_phone, linkedin_url
           FROM close_contact_directory WHERE close_lead_id = 'lead_New14'`,
        )
      ).rows[0];
      assert.deepEqual(row, {
        referral_source: "INC42",
        country: "IN",
        city: "Bengaluru",
        active_opportunity_stage: "NDA/POC (50%)",
        is_unsubscribed: true,
        primary_phone: "+91 80 1234 5678",
        linkedin_url: "https://www.linkedin.com/in/priyarao",
      });
    });
  } finally {
    await db.close();
  }
});
