import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import {
  CONTACT_PAGE_SIZE,
  contactDirectoryQuery,
  contactSelectionQuery,
  countActiveFilters,
  EMPTY_CONTACT_FILTERS,
  pageRange,
  parseContactFilters,
  parsePageSize,
  REVIEW_PAGE_SIZES,
  serializeContactFilters,
  TABLE_PAGE_SIZES,
} from "../lib/contact-directory";
import { summarizePriorRecipients } from "../lib/prior-recipients";

test("contact API sends allowlisted server ordering, search and pagination to PostgREST", async () => {
  let requested: URL | undefined;
  const db = createClient("https://example.supabase.co", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => { requested = new URL(String(input)); return Response.json([], { headers: { "Content-Range": "*/0" } }); } },
  });
  for (const [sort, column] of [["name", "name_sort"], ["company", "company_sort"], ["created", "close_created_at"], ["__proto__", "name_sort"], ["source_data", "name_sort"]]) {
    for (const direction of ["asc", "desc"]) {
      const { error } = await contactDirectoryQuery(db, new URLSearchParams({ q: "Acme", page: "2", sort, direction }));
      assert.equal(error, null);
      assert.equal(requested?.pathname, "/rest/v1/close_contact_directory");
      assert.equal(requested?.searchParams.get("order"), `${column}.${direction}.nullslast,contact_key.asc`);
      assert.equal(requested?.searchParams.get("offset"), "12");
      assert.equal(requested?.searchParams.get("limit"), "6");
      assert.match(requested!.searchParams.get("or")!, /company_name.ilike.%Acme%/);
      assert.ok(!requested?.searchParams.get("select")?.includes("source_data"));
    }
  }
  await contactDirectoryQuery(db, new URLSearchParams({ page: "-1", direction: "invalid" }));
  assert.equal(requested?.searchParams.get("order"), "name_sort.asc.nullslast,contact_key.asc");
  assert.equal(requested?.searchParams.get("offset"), "0");
  await contactDirectoryQuery(db, new URLSearchParams({ hasEmail: "1" }));
  assert.match(requested!.search, /email=not\.is\.null/);
  assert.match(requested!.search, /email=neq\./);
});

test("contact view sorts timestamp instants and retains underlying membership RLS", async () => {
  const db = new PGlite();
  const member = "11111111-1111-4111-8111-111111111111";
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
      CREATE TABLE public.close_leads(close_lead_id text primary key, contact_name text, company_name text, email text, source_data jsonb DEFAULT '{}');
      INSERT INTO auth.users VALUES ('${member}');`);
    for (const file of ["202611100001_outreach_foundation.sql", "202611100002_outreach_send_gate.sql", "202611100003_app_preview.sql", "202611100004_outlook_self_service.sql", "202611100005_contact_sorting.sql"]) {
      await db.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), "utf8"));
    }
    await db.query("INSERT INTO public.outreach_members(user_id) VALUES ($1)", [member]);
    const rows = [
      ["a", " Zoe ", "Acme", "2025-02-24T07:00:00Z"],
      ["b", "alice", "beta", "2025-02-24T08:00:00+02:00"],
      ["c", "ALICE", "acme", "2025-02-24T07:00:00+00:00"],
      ["d", "", "", null], ["e", null, null, "not-a-date"],
      ["f", "Bob", "Gamma", "2025-02-30T00:00:00Z"],
    ];
    for (const [id, name, company, date] of rows) await db.query("INSERT INTO public.close_leads VALUES ($1,$2,$3,'test@example.com',$4)", [id, name, company, JSON.stringify({ date_created: date })]);
    await db.exec(`SET ROLE authenticated; SET request.jwt.claim.sub = '${member}';`);
    async function ids(sql: string) { return (await db.query<{ close_lead_id: string }>(sql)).rows.map(r => r.close_lead_id); }
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory ORDER BY close_created_at ASC NULLS LAST,close_lead_id"), ["b", "a", "c", "d", "e", "f"]);
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory ORDER BY close_created_at DESC NULLS LAST,close_lead_id"), ["a", "c", "b", "d", "e", "f"]);
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory ORDER BY name_sort ASC NULLS LAST,close_lead_id"), ["b", "c", "f", "a", "d", "e"]);
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory ORDER BY company_sort DESC NULLS LAST,close_lead_id"), ["f", "b", "a", "c", "d", "e"]);
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory WHERE company_name ILIKE '%acme%' ORDER BY close_created_at DESC NULLS LAST,close_lead_id LIMIT 1 OFFSET 1"), ["c"]);
    await db.exec("SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222'");
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory"), []);
    await db.exec(`RESET ROLE; UPDATE public.outreach_members SET is_active=false; SET ROLE authenticated; SET request.jwt.claim.sub='${member}'`);
    assert.deepEqual(await ids("SELECT * FROM public.close_contact_directory"), []);
    await db.exec("RESET ROLE; SET ROLE anon");
    await assert.rejects(db.query("SELECT * FROM public.close_contact_directory"), /permission denied/);
  } finally { await db.close(); }
});

test("pageRange renders full small lists and compact windowed jumps with ellipses", () => {
  assert.deepEqual(pageRange(0, 1), [0]);
  assert.deepEqual(pageRange(2, 5), [0, 1, 2, 3, 4]);
  assert.deepEqual(pageRange(0, 35), [0, 1, 2, 3, "ellipsis", 34]);
  assert.deepEqual(pageRange(3, 35), [0, 1, 2, 3, 4, "ellipsis", 34]);
  assert.deepEqual(pageRange(10, 35), [0, "ellipsis", 9, 10, 11, "ellipsis", 34]);
  assert.deepEqual(pageRange(34, 35), [0, "ellipsis", 31, 32, 33, 34]);
  assert.deepEqual(pageRange(99, 10), [0, "ellipsis", 6, 7, 8, 9]);
});

test("composable Close filters serialize, parse, and translate to PostgREST directory & bulk selection queries", async () => {
  let requested: URL | undefined;
  const db = createClient("https://example.supabase.co", "test-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async input => { requested = new URL(String(input)); return Response.json([], { headers: { "Content-Range": "*/0" } }); } },
  });

  const filters = {
    ...EMPTY_CONTACT_FILTERS,
    q: "Acme",
    hasEmail: true,
    primaryOnly: true,
    hasPhone: true,
    hideUnsubscribed: true,
    hasOpportunity: "yes" as const,
    title: "CTO",
    leadStatus: ["HOT", "Qualified"],
    opportunityStage: ["First Discussion (10%)", "Proposal Sent (70%)"],
    opportunityStatus: ["active"],
    owner: ["Prinkan Pal"],
    referralSource: ["Stotio", "Meghana's Network"],
    jobFunction: ["Information Technology"],
    seniorityLevel: ["CXO"],
    industry: ["Software"],
    country: ["US", "IN"],
  };

  assert.equal(countActiveFilters(filters), 20);
  assert.equal(countActiveFilters(filters, false), 19);

  const params = serializeContactFilters(filters);
  assert.deepEqual(parseContactFilters(params), filters);

  await contactDirectoryQuery(db, params);
  assert.equal(requested?.pathname, "/rest/v1/close_contact_directory");
  assert.equal(requested?.searchParams.get("is_primary_contact"), "eq.true");
  assert.equal(requested?.searchParams.get("has_phone"), "eq.true");
  assert.equal(requested?.searchParams.get("is_unsubscribed"), "eq.false");
  assert.equal(requested?.searchParams.get("has_opportunity"), "eq.true");
  assert.equal(requested?.searchParams.get("contact_title"), "ilike.%CTO%");
  assert.match(requested!.searchParams.get("lead_status")!, /^in\.\(/);
  assert.match(requested!.searchParams.get("opportunity_stages")!, /^ov\.\{/);
  assert.match(requested!.searchParams.get("opportunity_status_types")!, /^ov\.\{/);
  assert.match(requested!.searchParams.get("owners")!, /^ov\.\{/);
  assert.match(requested!.searchParams.get("referral_source")!, /^in\.\(/);
  assert.match(requested!.searchParams.get("country")!, /^in\.\(/);
  assert.match(requested!.searchParams.get("or")!, /contact_title\.ilike\.%Acme%/);

  // Bulk selection enforces email non-null + is_unsubscribed=false even when caller didn't toggle them
  const bareParams = serializeContactFilters({ ...EMPTY_CONTACT_FILTERS, leadStatus: ["HOT"] });
  await contactSelectionQuery(db, bareParams);
  assert.equal(requested?.searchParams.get("limit"), "1000");
  assert.equal(requested?.searchParams.get("is_unsubscribed"), "eq.false");
  assert.match(requested!.search, /email=not\.is\.null/);
  assert.match(requested!.search, /lead_status=in\./);

  // excludeCampaign routes both directory and bulk selection through the server-side exclusion RPC
  const sourceId = "11111111-1111-4111-8111-111111111111";
  const excludedParams = new URLSearchParams({ excludeCampaign: sourceId, status: "HOT" });
  await contactDirectoryQuery(db, excludedParams);
  assert.equal(requested?.pathname, "/rest/v1/rpc/close_contact_directory_excluding_campaign");
  assert.match(requested!.search, /lead_status=in\./);
  assert.match(requested!.searchParams.get("select")!, /name_sort/);
  assert.match(requested!.searchParams.get("select")!, /company_sort/);
  assert.match(requested!.searchParams.get("select")!, /close_created_at/);

  await contactSelectionQuery(db, excludedParams);
  assert.equal(requested?.pathname, "/rest/v1/rpc/close_contact_directory_excluding_campaign");
  assert.equal(requested?.searchParams.get("limit"), "1000");
  assert.equal(requested?.searchParams.get("is_unsubscribed"), "eq.false");
  assert.match(requested!.searchParams.get("select")!, /name_sort/);
  assert.match(requested!.searchParams.get("select")!, /company_sort/);
  assert.match(requested!.searchParams.get("select")!, /close_created_at/);

  // Malformed excludeCampaign is safely ignored and falls back to normal table
  await contactDirectoryQuery(db, new URLSearchParams({ excludeCampaign: "not-a-uuid" }));
  assert.equal(requested?.pathname, "/rest/v1/close_contact_directory");

  // onlyCampaign routes both directory and bulk selection through close_contact_directory_only_campaign
  const onlyParams = new URLSearchParams({ onlyCampaign: sourceId, status: "HOT" });
  await contactDirectoryQuery(db, onlyParams);
  assert.equal(requested?.pathname, "/rest/v1/rpc/close_contact_directory_only_campaign");
  assert.match(requested!.search, /lead_status=in\./);
  assert.match(requested!.searchParams.get("select")!, /name_sort/);

  await contactSelectionQuery(db, onlyParams);
  assert.equal(requested?.pathname, "/rest/v1/rpc/close_contact_directory_only_campaign");
  assert.equal(requested?.searchParams.get("limit"), "1000");
  assert.match(requested!.searchParams.get("select")!, /company_sort/);

  // Allowlisted limit parameter up to 100 rows per page; invalid limits clamp back to default
  await contactDirectoryQuery(db, new URLSearchParams({ page: "1", limit: "100" }));
  assert.equal(requested?.searchParams.get("limit"), "100");
  assert.equal(requested?.searchParams.get("offset"), "100");
  await contactDirectoryQuery(db, new URLSearchParams({ page: "1", limit: "500" }));
  assert.equal(requested?.searchParams.get("limit"), String(CONTACT_PAGE_SIZE));
  assert.equal(parsePageSize("50", TABLE_PAGE_SIZES, 6), 50);
  assert.equal(parsePageSize("999", TABLE_PAGE_SIZES, 6), 6);
  assert.equal(parsePageSize("100", REVIEW_PAGE_SIZES, 8), 100);
});

test("summarizePriorRecipients numbers waves chronologically, deduplicates by email, and tracks repeat sends", () => {
  const wave2 = {
    id: "22222222-2222-4222-8222-222222222222",
    subject_template: "Follow-up Wave 2",
    status: "submitted",
    created_at: "2026-03-05T10:00:00Z",
    source_campaign_id: "11111111-1111-4111-8111-111111111111",
  };
  const wave1 = {
    id: "11111111-1111-4111-8111-111111111111",
    subject_template: "Initial Wave 1",
    status: "submitted",
    created_at: "2026-03-01T10:00:00Z",
    source_campaign_id: null,
  };
  const summary = summarizePriorRecipients(
    [wave2, wave1],
    [
      {
        campaign_id: wave1.id,
        close_lead_id: "lead_A",
        contact_key: "ce_" + "a".repeat(32),
        recipient_name: "Ada Lovelace",
        recipient_email: "ada@acme.example",
        normalized_email: "ada@acme.example",
        company_name: "Acme",
        status: "submitted",
        submitted_at: "2026-03-01T12:00:00Z",
        due_at: null,
        created_at: "2026-03-01T10:00:00Z",
      },
      {
        campaign_id: wave2.id,
        close_lead_id: "lead_A",
        contact_key: "ce_" + "a".repeat(32),
        recipient_name: "Ada Lovelace",
        recipient_email: "ADA@acme.example",
        normalized_email: "ada@acme.example",
        company_name: "Acme",
        status: "queued",
        submitted_at: null,
        due_at: "2026-03-06T09:00:00Z",
        created_at: "2026-03-05T10:00:00Z",
      },
      {
        campaign_id: wave1.id,
        close_lead_id: "lead_B",
        contact_key: "ce_" + "b".repeat(32),
        recipient_name: "Bob Stone",
        recipient_email: "bob@beta.example",
        normalized_email: "bob@beta.example",
        company_name: "Beta",
        status: "submitted",
        submitted_at: "2026-03-01T12:05:00Z",
        due_at: null,
        created_at: "2026-03-01T10:00:00Z",
      },
    ],
  );

  assert.deepEqual(summary.campaigns.map(c => [c.wave, c.subject]), [
    [1, "Initial Wave 1"],
    [2, "Follow-up Wave 2"],
  ]);
  assert.equal(summary.recipients.length, 2);
  // Most recent send first: Ada (Wave 2, queued for Mar 6, sent 2x) before Bob (Wave 1, Mar 1)
  assert.equal(summary.recipients[0].normalized_email, "ada@acme.example");
  assert.equal(summary.recipients[0].wave, 2);
  assert.equal(summary.recipients[0].send_count, 2);
  assert.equal(summary.recipients[0].status, "queued");
  assert.equal(summary.recipients[1].normalized_email, "bob@beta.example");
  assert.equal(summary.recipients[1].wave, 1);
  assert.equal(summary.recipients[1].send_count, 1);
});
