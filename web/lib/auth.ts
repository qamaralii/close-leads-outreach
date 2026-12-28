import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { sessionClient } from "./supabase";

export const requireMember = cache(async () => {
  const db = await sessionClient();
  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) redirect("/login");
  const { data: member } = await db.from("outreach_members").select("is_active").eq("user_id", user.id).single();
  if (!member?.is_active) redirect("/access");
  return { db, user };
});
