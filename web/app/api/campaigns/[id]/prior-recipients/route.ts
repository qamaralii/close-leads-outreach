import { NextRequest } from "next/server";
import { z } from "zod";
import { requireMember } from "@/lib/auth";
import { loadCampaignPriorRecipients } from "@/lib/prior-recipients";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { db } = await requireMember();
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) {
    return Response.json({ error: "Invalid campaign ID." }, { status: 400 });
  }
  try {
    const payload = await loadCampaignPriorRecipients(db, id);
    if (!payload) return Response.json({ error: "Campaign not found." }, { status: 404 });
    return Response.json(payload, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "Could not load prior campaign recipients." }, { status: 500 });
  }
}
