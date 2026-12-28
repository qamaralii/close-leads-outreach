import { NextRequest } from "next/server";
import { requireMember } from "@/lib/auth";
import { loadContactDirectory } from "@/lib/contact-directory";

export async function GET(request: NextRequest) {
  const { db } = await requireMember();
  const includeSummary = request.nextUrl.searchParams.get("summary") !== "0";
  const { data, count, summary, error } = await loadContactDirectory(db, request.nextUrl.searchParams, includeSummary);
  if (error) return Response.json({ error: "Contact lookup failed." }, { status: 500 });
  return Response.json(
    { contacts: data, count, summary },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
