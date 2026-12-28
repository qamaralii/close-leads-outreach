import { requireAdmin } from "@/lib/auth";
import { adminClient } from "@/lib/supabase";
import { AppShell } from "../../shell";
import { TeamPanel, type TeamMemberRow } from "./team-panel";

export const dynamic = "force-dynamic";

export default async function Page() {
  const { user } = await requireAdmin();
  const admin = adminClient();

  const [membersRes, connectionsRes, authUsersRes] = await Promise.all([
    admin.from("outreach_members").select("user_id,role,is_active,created_at").order("created_at", { ascending: false }),
    admin.from("outlook_connections").select("user_id,mailbox_email,status"),
    admin.auth.admin.listUsers({ page: 1, perPage: 200 }),
  ]);

  const emailById = new Map<string, string>();
  for (const authUser of authUsersRes.data?.users ?? []) {
    if (authUser.email) emailById.set(authUser.id, authUser.email);
  }
  const outlookByUser = new Map<string, { mailbox_email: string; status: string }>();
  for (const conn of connectionsRes.data ?? []) {
    outlookByUser.set(conn.user_id, { mailbox_email: conn.mailbox_email, status: conn.status });
  }

  const members: TeamMemberRow[] = (membersRes.data ?? []).map(row => {
    const conn = outlookByUser.get(row.user_id);
    return {
      user_id: row.user_id,
      email: emailById.get(row.user_id) ?? row.user_id,
      role: row.role === "admin" ? "admin" : "member",
      is_active: Boolean(row.is_active),
      created_at: row.created_at,
      outlook_email: conn?.mailbox_email ?? null,
      outlook_active: conn?.status === "active",
    };
  });

  const ownOutlook = outlookByUser.get(user.id)?.status === "active";

  return (
    <AppShell
      userEmail={user.email ?? ""}
      isAdmin
      crumbs={[{ label: "Campaigns", href: "/" }, { label: "Team & invites" }]}
      outlookConnected={ownOutlook}
    >
      <div className="page-head">
        <div>
          <h1>Team &amp; invites</h1>
          <p>Provision Outreach accounts with generated passwords, assign admin access, and manage active members.</p>
        </div>
      </div>
      <TeamPanel members={members} currentUserId={user.id} />
    </AppShell>
  );
}
