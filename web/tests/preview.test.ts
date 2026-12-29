import test from "node:test";
import assert from "node:assert/strict";
import { inferFirstNameFromEmail, parseContactName, requestSchema, resolvePreview, validEmail, type Lead } from "../lib/preview";

const input = { requestId: "ad5eb73e-9e53-4f97-9e41-bc4d59d61c01", leadIds: ["lead_A"], subject: "Hello {{company}}", body: "Hi {{first_name}},\n\nHow are you?" };
const lead: Lead = { close_lead_id: "lead_A", company_name: "Example", contact_name: "Ada Smith", first_name: "Ada", email: "Ada@example.com" };

test("renders exact messages and preserves line breaks", () => {
  const result = resolvePreview(input, [lead], new Set());
  assert.equal(result.recipients[0].rendered_subject, "Hello Example");
  assert.equal(result.recipients[0].rendered_body, "Hi Ada,\n\nHow are you?");
});
test("selection order controls case-insensitive deduplication", () => {
  const result = resolvePreview({ ...input, leadIds: ["lead_B", "lead_A"] }, [lead, { ...lead, close_lead_id: "lead_B", email: "ADA@example.com" }], new Set());
  assert.equal(result.recipients[0].close_lead_id, "lead_B");
  assert.deepEqual(result.excluded, [{ close_lead_id: "lead_A", reason: "duplicate_email" }]);
});
test("suppression and invalid email are excluded", () => {
  const result = resolvePreview({ ...input, leadIds: ["lead_A", "lead_B", "lead_C"] }, [lead, { ...lead, close_lead_id: "lead_B", email: "bad address" }, { ...lead, close_lead_id: "lead_C", email: "ok@example.com" }], new Set(["ada@example.com"]));
  assert.equal(result.recipients.length, 1);
  assert.deepEqual(result.excluded.map(r => r.reason), ["suppressed", "missing_or_invalid_email"]);
});
test("missing personalization blocks the whole preview", () => {
  assert.throws(
    () => resolvePreview(input, [{ ...lead, first_name: null, contact_name: null, email: "info@example.com" }], new Set()),
    /Missing first_name/,
  );
});
test("first_name falls back from Close name to safe email-derived name while rejecting generic/automailer emails", () => {
  assert.equal(inferFirstNameFromEmail("shreyas@merisis.in"), "Shreyas");
  assert.equal(inferFirstNameFromEmail("joseph.knarikulam@nsrcel.iimb.ac.in"), "Joseph");
  assert.equal(inferFirstNameFromEmail("rohit23+tag@example.com"), "Rohit");
  assert.equal(inferFirstNameFromEmail("j.jethanandani@accenture.com"), "J");
  assert.equal(inferFirstNameFromEmail("k.a.damodaran@accenture.com"), "K");
  assert.equal(inferFirstNameFromEmail("t-hema@mail.nasscom.in"), "Hema");
  assert.equal(inferFirstNameFromEmail("dev.prakash@in.bosch.com"), "Dev");
  assert.equal(inferFirstNameFromEmail("dev@company.com"), null);
  assert.equal(inferFirstNameFromEmail("e-tdscertificate@hdfcbank.com"), null);
  assert.equal(inferFirstNameFromEmail("corporatenetbanking.automailer@hdfcbank.com"), null);
  assert.equal(inferFirstNameFromEmail("info@company.com"), null);
  assert.equal(inferFirstNameFromEmail("noreply@company.com"), null);
  assert.equal(inferFirstNameFromEmail("a@company.com"), null);

  const inferred = resolvePreview(
    input,
    [{ ...lead, first_name: null, contact_name: null, email: "anupam.joshi@nykaa.com" }],
    new Set(),
  );
  assert.equal(inferred.recipients[0].rendered_body, "Hi Anupam,\n\nHow are you?");
});
test("subject injection and recursive placeholders are rejected", () => {
  assert.throws(() => resolvePreview(input, [{ ...lead, company_name: "Example\r\nBcc: someone" }], new Set()), /subject line breaks/);
  assert.throws(() => resolvePreview(input, [{ ...lead, company_name: "{{first_name}}" }], new Set()), /Invalid personalized/);
});
test("unsupported placeholders and malformed braces are rejected", () => {
  for (const subject of ["{{email}}", "{{{company}}}", "{{company", "company}}"])
    assert.throws(() => resolvePreview({ ...input, subject }, [lead], new Set()), /Supported placeholders/);
});
test("static messages do not require personalization data", () => {
  assert.equal(resolvePreview({ ...input, subject: "Hello", body: "A message." }, [{ ...lead, first_name: null, company_name: null }], new Set()).recipients.length, 1);
});
test("request schema rejects caller identity and sender overrides", () => {
  for (const field of ["user_id", "sender_connection_id", "is_html", "send_mode"])
    assert.equal(requestSchema.safeParse({ ...input, [field]: "override" }).success, false);
  assert.equal(requestSchema.safeParse({ ...input, leadIds: [] }).success, false);
  assert.equal(requestSchema.safeParse({ ...input, requestId: "not-a-uuid" }).success, false);
});
test("email validation rejects address lists and malformed domains", () => {
  for (const email of ["a@example.com,b@example.com", "a..b@example.com", "a@-example.com", "a@example..com", "x\n@example.com"])
    assert.equal(validEmail(email), false);
  assert.equal(validEmail("person+test@example.com"), true);
});
test("multiple contact-email rows under the same Close lead resolve independently and keep legacy lead IDs working", () => {
  const keyA = "ce_" + "a".repeat(32);
  const keyB = "ce_" + "b".repeat(32);
  const keyC = "ce_" + "c".repeat(32);
  assert.equal(requestSchema.safeParse({ ...input, leadIds: [keyA, keyB, "lead_Legacy"] }).success, true);
  assert.equal(requestSchema.safeParse({ ...input, leadIds: ["ce_short"] }).success, false);
  const rows: Lead[] = [
    { contact_key: keyA, close_lead_id: "lead_Acme", close_contact_id: "cont_1", company_name: "Acme", contact_name: "Ada Smith", first_name: "Ada", email: "ada@acme.com" },
    { contact_key: keyB, close_lead_id: "lead_Acme", close_contact_id: "cont_2", company_name: "Acme", contact_name: "Bob Jones", first_name: "Bob", email: "bob@acme.com" },
    { contact_key: keyC, close_lead_id: "lead_Acme", close_contact_id: "cont_1", company_name: "Acme", contact_name: "Ada Smith", first_name: "Ada", email: "ada.alt@acme.com" },
  ];
  const resolved = resolvePreview({ ...input, leadIds: [keyA, keyB, keyC] }, rows, new Set());
  assert.equal(resolved.recipients.length, 3);
  assert.deepEqual(resolved.recipients.map(r => r.recipient_email), ["ada@acme.com", "bob@acme.com", "ada.alt@acme.com"]);
  assert.deepEqual(resolved.recipients.map(r => r.rendered_body), ["Hi Ada,\n\nHow are you?", "Hi Bob,\n\nHow are you?", "Hi Ada,\n\nHow are you?"]);
  assert.deepEqual(resolved.recipients.map(r => r.close_contact_id), ["cont_1", "cont_2", "cont_1"]);
});

test("expanded merge variables render accurately in plain text and HTML-escape safely in HTML mode", () => {
  const richLead: Lead = {
    close_lead_id: "lead_Rich",
    company_name: "Acme & Co",
    contact_name: "Ada Lovelace",
    first_name: "Ada",
    last_name: "Lovelace",
    contact_title: "CTO & Co-Founder",
    email: "ada@acme.example",
    industry: "Software",
    referral_source: "Stotio",
    city: "Austin",
    country: "US",
  };
  const plain = resolvePreview(
    {
      ...input,
      leadIds: ["lead_Rich"],
      subject: "{{full_name}} ({{title}}) at {{company}}",
      body: "Hi {{first_name}} {{last_name}}, saw {{referral_source}} in {{city}}, {{country}} ({{industry}}).",
    },
    [richLead],
    new Set(),
  );
  assert.equal(plain.recipients[0].rendered_subject, "Ada Lovelace (CTO & Co-Founder) at Acme & Co");
  assert.equal(plain.recipients[0].rendered_body, "Hi Ada Lovelace, saw Stotio in Austin, US (Software).");

  const html = resolvePreview(
    {
      ...input,
      leadIds: ["lead_Rich"],
      isHtml: true,
      subject: "Hello {{company}}",
      body: "<p>Hi {{full_name}}, {{title}} at {{company}}</p>",
    },
    [richLead],
    new Set(),
  );
  assert.equal(html.recipients[0].rendered_body, "<p>Hi Ada Lovelace, CTO &amp; Co-Founder at Acme &amp; Co</p>");

  assert.throws(
    () => resolvePreview({ ...input, leadIds: ["lead_Rich"], body: "In {{city}}" }, [{ ...richLead, city: null }], new Set()),
    /Missing city/,
  );
});

test("Close is_unsubscribed contacts auto-exclude unless explicitly overridden in allowUnsubscribedIds (global suppressions remain non-overridable)", () => {
  const keyA = "ce_" + "1".repeat(32);
  const keyB = "ce_" + "2".repeat(32);
  const rows: Lead[] = [
    { contact_key: keyA, close_lead_id: "lead_A", company_name: "Acme", contact_name: "Ada Smith", first_name: "Ada", email: "ada@acme.com", is_unsubscribed: true },
    { contact_key: keyB, close_lead_id: "lead_B", company_name: "Beta", contact_name: "Bob Jones", first_name: "Bob", email: "bob@beta.com", is_unsubscribed: false },
  ];

  // Auto-excluded by default
  const autoExcluded = resolvePreview({ ...input, leadIds: [keyA, keyB] }, rows, new Set());
  assert.deepEqual(autoExcluded.recipients.map(r => r.recipient_email), ["bob@beta.com"]);
  assert.deepEqual(autoExcluded.excluded, [{ close_lead_id: "lead_A", reason: "close_unsubscribed" }]);

  // Included when explicitly confirmed in allowUnsubscribedIds
  const overridden = resolvePreview({ ...input, leadIds: [keyA, keyB], allowUnsubscribedIds: [keyA] }, rows, new Set());
  assert.deepEqual(overridden.recipients.map(r => r.recipient_email), ["ada@acme.com", "bob@beta.com"]);
  assert.deepEqual(overridden.excluded, []);

  // Global email_suppressions cannot be bypassed by allowUnsubscribedIds
  const globallySuppressed = resolvePreview(
    { ...input, leadIds: [keyA, keyB], allowUnsubscribedIds: [keyA] },
    rows,
    new Set(["ada@acme.com"]),
  );
  assert.deepEqual(globallySuppressed.recipients.map(r => r.recipient_email), ["bob@beta.com"]);
  assert.deepEqual(globallySuppressed.excluded, [{ close_lead_id: "lead_A", reason: "suppressed" }]);

  // requestSchema accepts optional allowUnsubscribedIds and defaults cleanly for legacy drafts
  const legacyParsed = requestSchema.parse(input);
  assert.deepEqual(legacyParsed.allowUnsubscribedIds, []);
  const overrideParsed = requestSchema.parse({ ...input, allowUnsubscribedIds: [keyA] });
  assert.deepEqual(overrideParsed.allowUnsubscribedIds, [keyA]);
});

test("duplicated campaign excludes prior sent emails by default and allows including them when excludePriorSent is false", () => {
  const keyA = "ce_" + "3".repeat(32);
  const keyB = "ce_" + "4".repeat(32);
  const sourceId = "11111111-1111-4111-8111-111111111111";
  const rows: Lead[] = [
    { contact_key: keyA, close_lead_id: "lead_A", company_name: "Acme", contact_name: "Ada Smith", first_name: "Ada", email: "Ada@acme.com" },
    { contact_key: keyB, close_lead_id: "lead_B", company_name: "Beta", contact_name: "Bob Jones", first_name: "Bob", email: "bob@beta.com" },
  ];
  const prior = new Set(["ada@acme.com"]);

  const excluded = resolvePreview({ ...input, leadIds: [keyA, keyB], excludePriorSent: true }, rows, new Set(), prior);
  assert.deepEqual(excluded.recipients.map(r => r.recipient_email), ["bob@beta.com"]);
  assert.deepEqual(excluded.excluded, [{ close_lead_id: "lead_A", reason: "already_sent_in_source" }]);

  const included = resolvePreview({ ...input, leadIds: [keyA, keyB], excludePriorSent: false }, rows, new Set(), prior);
  assert.deepEqual(included.recipients.map(r => r.recipient_email), ["Ada@acme.com", "bob@beta.com"]);
  assert.deepEqual(included.excluded, []);

  const parsed = requestSchema.parse({ ...input, sourceCampaignId: sourceId, excludePriorSent: true });
  assert.equal(parsed.sourceCampaignId, sourceId);
  assert.equal(parsed.excludePriorSent, true);
  assert.equal(requestSchema.safeParse({ ...input, sourceCampaignId: "not-a-uuid" }).success, false);
});

test("parseContactName fixes Outlook Last-comma-First, email-as-name, honorifics, initials, dotted usernames, and casing", () => {
  // Real Outlook/Close "Last, First" contacts (even when Close saved raw first_name="K," / "Haque,")
  assert.deepEqual(
    parseContactName({ contact_name: "K, Preetham", first_name: "K,", last_name: "Preetham", email: "preetham.k@netapp.com" }),
    { firstName: "Preetham", lastName: "K", fullName: "Preetham K", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "Haque, Syed", first_name: "Haque,", last_name: "Syed", email: "syed.haque@philips.com" }),
    { firstName: "Syed", lastName: "Haque", fullName: "Syed Haque", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "Gangolli, Asha", first_name: "Gangolli,", last_name: "Asha", email: "asha.gk@netapp.com" }),
    { firstName: "Asha", lastName: "Gangolli", fullName: "Asha Gangolli", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "Doshi, Rushabh", first_name: "Doshi,", last_name: "Rushabh", email: "rushabh.doshi@unilever.com" }),
    { firstName: "Rushabh", lastName: "Doshi", fullName: "Rushabh Doshi", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "Kapasi, Jay N.", first_name: "Kapasi,", last_name: "N.", email: "jay.n.kapasi@accenture.com" }),
    { firstName: "Jay", lastName: "Kapasi", fullName: "Jay N. Kapasi", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "H M, Kantharaj", first_name: "H", last_name: "Kantharaj", email: "kantharaj.hm@philips.com" }),
    { firstName: "Kantharaj", lastName: "H M", fullName: "Kantharaj H M", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "Sharma1, Seema", first_name: "Sharma1,", last_name: "Seema", email: "seema.sharma1@dell.com" }),
    { firstName: "Seema", lastName: "Sharma", fullName: "Seema Sharma", inferredFromEmail: false },
  );
  assert.deepEqual(
    parseContactName({ contact_name: "GUJJULA, SHALINI", first_name: "GUJJULA,", last_name: "SHALINI", email: "shalini.gujjula@carrier.com" }),
    { firstName: "Shalini", lastName: "Gujjula", fullName: "Shalini Gujjula", inferredFromEmail: false },
  );

  // Preserves intentional mixed case & generational/credential suffixes
  assert.equal(
    parseContactName({ contact_name: "McBride, Amanda R.", first_name: "McBride,", last_name: "R.", email: "amanda@example.com" }).lastName,
    "McBride",
  );
  assert.equal(
    parseContactName({ contact_name: "John Smith, PhD", first_name: "John", last_name: "PhD", email: "john@example.com" }).firstName,
    "John",
  );

  // Email stored as contact_name falls back to email-derived name (and rejects generic mailboxes)
  assert.deepEqual(
    parseContactName({ contact_name: "harish.sreedasyam@accenture.com", first_name: "harish.sreedasyam@accenture.com", last_name: null, email: "harish.sreedasyam@accenture.com" }),
    { firstName: "Harish", lastName: null, fullName: "Harish", inferredFromEmail: true },
  );
  assert.equal(
    parseContactName({ contact_name: "usergroups@snowflake.com", first_name: "usergroups@snowflake.com", last_name: null, email: "usergroups@snowflake.com" }).firstName,
    null,
  );

  // Honorifics, leading initials, dotted usernames, annotations, and ALL CAPS
  assert.equal(parseContactName({ contact_name: "Capt. Manoj Kumar Kalamegam", first_name: "Capt.", last_name: "Kalamegam", email: "m@example.com" }).firstName, "Manoj");
  assert.equal(parseContactName({ contact_name: "K. Radhika Yadav", first_name: "K.", last_name: "Yadav", email: "r@example.com" }).firstName, "Radhika");
  assert.equal(parseContactName({ contact_name: "K.S. Anish Pillai", first_name: "K.S.", last_name: "Pillai", email: "a@example.com" }).firstName, "Anish");
  assert.equal(parseContactName({ contact_name: "manoj.kumar .", first_name: "manoj.kumar", last_name: ".", email: "manoj.kumar@example.com" }).firstName, "Manoj");
  assert.equal(parseContactName({ contact_name: "ritik.chauhan2", first_name: "ritik.chauhan2", last_name: null, email: "ritik.chauhan2@example.com" }).firstName, "Ritik");
  assert.equal(parseContactName({ contact_name: "PRASAD DIWANJI", first_name: "PRASAD", last_name: "DIWANJI", email: "p@example.com" }).firstName, "Prasad");
  assert.equal(parseContactName({ contact_name: "PYLON - Suyash", first_name: "PYLON", last_name: "Suyash", email: "s@example.com" }).firstName, "Suyash");
  assert.equal(parseContactName({ contact_name: "Vinit/ Raghav", first_name: "Vinit/", last_name: "Raghav", email: "v@example.com" }).firstName, "Vinit");

  // End-to-end preview rendering verifies no double comma ("Dear Preetham," instead of "Dear K,,")
  const preview = resolvePreview(
    { ...input, leadIds: ["lead_A"], subject: "Hello {{first_name}}", body: "Dear {{first_name}}," },
    [{ ...lead, contact_name: "K, Preetham", first_name: "K,", last_name: "Preetham", email: "preetham.k@netapp.com" }],
    new Set(),
  );
  assert.equal(preview.recipients[0].rendered_body, "Dear Preetham,");

  // Already-customized recipient does not block draft edit when a template placeholder is missing
  const customMap = new Map([["info@example.com", { rendered_subject: "Custom Subject", rendered_body: "Custom Body" }]]);
  const preserved = resolvePreview(
    { ...input, leadIds: ["lead_A"], subject: "Hello {{first_name}}", body: "Dear {{first_name}}," },
    [{ ...lead, contact_name: null, first_name: null, email: "info@example.com" }],
    new Set(),
    new Set(),
    customMap,
  );
  assert.equal(preserved.recipients[0].rendered_subject, "Custom Subject");
  assert.equal(preserved.recipients[0].rendered_body, "Custom Body");
});
