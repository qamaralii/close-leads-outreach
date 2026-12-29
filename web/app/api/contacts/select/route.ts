import { NextRequest } from "next/server";
import { requireMember } from "@/lib/auth";
import { contactSelectionQuery, MAX_BULK_SELECT } from "@/lib/contact-directory";

export async function GET(request: NextRequest) {
  const { db } = await requireMember();
  const { data, count, error } = await contactSelectionQuery(db, request.nextUrl.searchParams);
  if (error) return Response.json({ error: "Could not load matching contacts." }, { status: 500 });
  const rows = (data ?? []) as unknown as {
    contact_key: string;
    close_lead_id: string;
    contact_name: string | null;
    email: string | null;
  }[];
  const contacts = rows.map(r => ({
    contact_key: r.contact_key,
    close_lead_id: r.close_lead_id,
    contact_name: r.contact_name,
    email: r.email,
  }));
  return Response.json(
    {
      contacts,
      totalEligible: count ?? contacts.length,
      truncated: (count ?? contacts.length) > MAX_BULK_SELECT,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
