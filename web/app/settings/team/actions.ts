"use server";

import { revalidatePath } from "next/cache";
import { requireMember } from "@/lib/auth";
import { adminClient, sessionClient } from "@/lib/supabase";
import { inviteMemberSchema, resetPasswordSchema, updateAccessSchema, type TeamRole } from "@/lib/team";
import { z } from "zod";

export type InviteMemberResult =
  | { ok: true; created: { email: string; password: string; role: TeamRole; appUrl: string } }
  | { ok: false; error: string };

export type TeamActionResult = { ok: true; message?: string } | { ok: false; error: string };

async function verifyAdminActor() {
  const ctx = await requireMember();
  if (!ctx.isAdmin) return null;
  return ctx;
}

function publicAppUrl() {
  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`;
  return "http://localhost:3000";
}

export async function inviteMember(_: InviteMemberResult | null, form: FormData): Promise<InviteMemberResult> {
  const actor = await verifyAdminActor();
  if (!actor) return { ok: false, error: "Admin access is required to invite accounts." };

  const parsed = inviteMemberSchema.safeParse({
    email: form.get("email"),
    role: form.get("role") ?? "member",
    password: form.get("password"),
  });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message || "Check the email, role, and password." };
  }

  const { email, role, password } = parsed.data;
  const admin = adminClient();

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (createError || !created?.user?.id) {
    const msg = createError?.message?.toLowerCase() ?? "";
    if (msg.includes("already") || msg.includes("registered") || msg.includes("exists")) {
      return { ok: false, error: "An account with this email already exists. Use Reset password or Reactivate below." };
    }
    return { ok: false, error: "Could not create this account right now. Check the email and try again." };
  }

  const newUserId = created.user.id;
  const { error: memberError } = await admin.rpc("set_outreach_member_access", {
    p_actor_id: actor.user.id,
    p_target_user_id: newUserId,
    p_role: role,
    p_is_active: true,
  });
  if (memberError) {
    // Roll back the orphaned Auth user so the admin can cleanly retry.
    await admin.auth.admin.deleteUser(newUserId).catch(() => {});
    return { ok: false, error: "Account could not be activated. Ensure migration 013 is applied and retry." };
  }

  revalidatePath("/settings/team");
  return { ok: true, created: { email, password, role, appUrl: publicAppUrl() } };
}

export async function updateMemberAccess(input: unknown): Promise<TeamActionResult> {
  const actor = await verifyAdminActor();
  if (!actor) return { ok: false, error: "Admin access is required." };

  const parsed = updateAccessSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Invalid member update request." };

  const { userId, role, isActive } = parsed.data;
  const admin = adminClient();
  const { error } = await admin.rpc("set_outreach_member_access", {
    p_actor_id: actor.user.id,
    p_target_user_id: userId,
    p_role: role,
    p_is_active: isActive,
  });
  if (error) {
    if (error.message.includes("your own")) return { ok: false, error: "You cannot deactivate or demote your own admin account." };
    if (error.message.includes("At least one active admin")) return { ok: false, error: "At least one active admin must remain." };
    if (error.message.includes("Admin access")) return { ok: false, error: "Admin access is required." };
    return { ok: false, error: "Could not update member access." };
  }

  revalidatePath("/settings/team");
  return { ok: true };
}

export async function resetMemberPassword(input: unknown): Promise<TeamActionResult> {
  const actor = await verifyAdminActor();
  if (!actor) return { ok: false, error: "Admin access is required." };

  const parsed = resetPasswordSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message || "Use a password of 12–128 characters." };

  const { userId, password } = parsed.data;
  const admin = adminClient();
  const { data: existing } = await admin.from("outreach_members").select("user_id").eq("user_id", userId).maybeSingle();
  if (!existing) return { ok: false, error: "Member not found." };

  const { error } = await admin.auth.admin.updateUserById(userId, { password, email_confirm: true });
  if (error) return { ok: false, error: "Could not reset password. Try a stronger password." };

  revalidatePath("/settings/team");
  return { ok: true };
}

export async function sendResetLink(input: unknown): Promise<TeamActionResult> {
  const actor = await verifyAdminActor();
  if (!actor) return { ok: false, error: "Admin access is required." };

  const parsed = z.object({ email: z.string().trim().email().max(254) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Valid member email required." };

  const db = await sessionClient();
  const { error } = await db.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${publicAppUrl()}/auth/password`,
  });
  if (error) return { ok: false, error: "Could not send password reset email. Check Supabase Auth SMTP limits." };
  return { ok: true, message: `Password reset email sent to ${parsed.data.email}.` };
}
