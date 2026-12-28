import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { sessionClient } from "./supabase";

export type MemberRole = "admin" | "member";

export const requireMember = cache(async () => {
  const db = await sessionClient();
  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) redirect("/login");
  const { data: member } = await db
    .from("outreach_members")
    .select("is_active,role")
    .eq("user_id", user.id)
    .single();
  if (!member?.is_active) redirect("/access");
  const role: MemberRole = member.role === "admin" ? "admin" : "member";
  return { db, user, role, isAdmin: role === "admin" };
});

export async function requireAdmin() {
  const ctx = await requireMember();
  if (!ctx.isAdmin) redirect("/");
  return ctx;
}
