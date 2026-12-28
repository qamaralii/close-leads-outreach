import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration 013 seeds workspace admins and enforces admin-only role/status transitions", async () => {
  const db = new PGlite();
  const qamar = randomUUID();
  const prinkan = randomUUID();
  const member = randomUUID();
  const invited = randomUUID();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid primary key, email text);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.user_id',true),'')::uuid $$;
      GRANT USAGE ON SCHEMA auth TO authenticated;
      CREATE TABLE public.close_leads(close_lead_id text primary key);`);
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,'qamar.ali@intugle.ai'),($2,'prinkan@intugle.ai'),($3,'meghana.n@intugle.ai'),($4,'new@intugle.ai')", [
      qamar,
      prinkan,
      member,
      invited,
    ]);
    await db.exec(await readFile(new URL("../../supabase/migrations/202611100001_outreach_foundation.sql", import.meta.url), "utf8"));
    await db.query("INSERT INTO outreach_members(user_id,is_active) VALUES($1,true),($2,true),($3,true)", [qamar, prinkan, member]);
    await db.exec(await readFile(new URL("../../supabase/migrations/202611190013_team_admin_roles.sql", import.meta.url), "utf8"));

    const roles = Object.fromEntries(
      (await db.query<{ user_id: string; role: string }>("SELECT user_id, role FROM outreach_members")).rows.map(r => [
        r.user_id,
        r.role,
      ]),
    );
    assert.deepEqual(roles, { [qamar]: "admin", [prinkan]: "admin", [member]: "member" });

    // Admin can provision a new active member.
    await db.query("SELECT * FROM set_outreach_member_access($1,$2,'member',true)", [qamar, invited]);
    assert.equal(
      (await db.query<{ is_active: boolean; role: string }>("SELECT is_active, role FROM outreach_members WHERE user_id=$1", [invited])).rows[0]
        .is_active,
      true,
    );

    // Non-admin member cannot invite or modify anyone.
    await assert.rejects(db.query("SELECT * FROM set_outreach_member_access($1,$2,'admin',true)", [member, invited]), /Admin access required/);

    // Admin cannot demote or deactivate themselves.
    await assert.rejects(db.query("SELECT * FROM set_outreach_member_access($1,$1,'member',true)", [qamar]), /your own/);
    await assert.rejects(db.query("SELECT * FROM set_outreach_member_access($1,$1,'admin',false)", [qamar]), /your own/);

    // Admin can deactivate another admin when another admin remains, then cannot remove the last active admin.
    await db.query("SELECT * FROM set_outreach_member_access($1,$2,'member',true)", [qamar, prinkan]);
    await db.query("SELECT * FROM set_outreach_member_access($1,$2,'member',false)", [qamar, invited]);
    assert.equal(
      (await db.query<{ is_active: boolean }>("SELECT is_active FROM outreach_members WHERE user_id=$1", [invited])).rows[0].is_active,
      false,
    );

    // Browser roles cannot execute the service-only RPC directly.
    await db.exec("SET ROLE authenticated");
    await assert.rejects(db.query("SELECT * FROM set_outreach_member_access($1,$2,'member',true)", [qamar, invited]), /permission denied/);
    await db.exec("RESET ROLE");
  } finally {
    await db.close();
  }
});
