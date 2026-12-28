import { NextRequest } from "next/server";
import { requireMember } from "@/lib/auth";
import { contactDirectoryQuery } from "@/lib/contact-directory";

export async function GET(request: NextRequest) {
  const { db } = await requireMember();
  const [directory, totalContacts, emailableContacts, totalCompanies] = await Promise.all([
    contactDirectoryQuery(db, request.nextUrl.searchParams),
    db.from("close_contact_directory").select("contact_key", { count: "exact", head: true }),
    db.from("close_contact_directory").select("contact_key", { count: "exact", head: true }).not("email", "is", null).neq("email", ""),
    db.from("close_leads").select("close_lead_id", { count: "exact", head: true }),
  ]);
  if (directory.error) return Response.json({ error: "Contact lookup failed." }, { status: 500 });
  const summary =
    !totalContacts.error && !emailableContacts.error && !totalCompanies.error
      ? {
          totalContacts: totalContacts.count ?? 0,
          emailableContacts: emailableContacts.count ?? 0,
          totalCompanies: totalCompanies.count ?? 0,
        }
      : null;
  return Response.json(
    { contacts: directory.data, count: directory.count, summary },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
