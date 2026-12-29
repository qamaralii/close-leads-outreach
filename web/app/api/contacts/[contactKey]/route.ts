import { NextRequest } from "next/server";
import { requireMember } from "@/lib/auth";

export type ContactDetailPayload = {
  contact: {
    contact_key: string;
    close_lead_id: string;
    close_contact_id: string;
    contact_name: string | null;
    first_name: string | null;
    last_name: string | null;
    contact_title: string | null;
    email: string | null;
    email_type: string | null;
    is_primary_contact: boolean;
    is_unsubscribed: boolean;
    primary_phone: string | null;
    phones: { phone: string; type: string; country: string }[];
    linkedin_url: string | null;
    urls: { url: string; type: string }[];
    contact_created_at: string | null;
    contact_updated_at: string | null;
  };
  lead: {
    close_lead_id: string;
    company_name: string | null;
    company_url: string | null;
    html_url: string | null;
    description: string | null;
    lead_status: string | null;
    industry: string | null;
    referral_source: string | null;
    job_function: string | null;
    seniority_level: string | null;
    country: string | null;
    city: string | null;
    state: string | null;
    created_by_name: string | null;
    updated_by_name: string | null;
    date_created: string | null;
    date_updated: string | null;
    last_synced_at: string | null;
    customFields: { key: string; value: string }[];
    addresses: { label: string; line: string }[];
    opportunities: {
      id: string;
      status_label: string;
      status_type: string;
      pipeline_name: string;
      user_name: string;
      contact_name: string;
      value_formatted: string;
      confidence: number | null;
      note: string;
      date_updated: string | null;
    }[];
  };
  siblings: {
    contact_key: string;
    contact_name: string | null;
    contact_title: string | null;
    email: string | null;
    is_primary_contact: boolean;
    is_unsubscribed: boolean;
  }[];
};

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function asString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(asString).filter(Boolean).join(", ");
  return "";
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ contactKey: string }> },
) {
  const { db } = await requireMember();
  const { contactKey } = await context.params;
  if (!/^ce_[a-f0-9]{32}$/.test(contactKey)) {
    return Response.json({ error: "Invalid contact key." }, { status: 400 });
  }

  const { data: contact, error: contactError } = await db
    .from("close_contact_emails")
    .select(
      "contact_key,close_lead_id,close_contact_id,contact_name,first_name,last_name,contact_title,email,email_type,is_primary_contact,is_unsubscribed,primary_phone,phones,linkedin_url,urls,contact_created_at,contact_updated_at",
    )
    .eq("contact_key", contactKey)
    .maybeSingle();

  if (contactError) return Response.json({ error: "Contact lookup failed." }, { status: 500 });
  if (!contact) return Response.json({ error: "Contact not found." }, { status: 404 });

  const [leadRes, siblingsRes] = await Promise.all([
    db
      .from("close_leads")
      .select(
        "close_lead_id,company_name,company_url,html_url,description,lead_status,industry,referral_source,job_function,seniority_level,country,city,state,created_by_name,updated_by_name,last_synced_at,source_data",
      )
      .eq("close_lead_id", contact.close_lead_id)
      .maybeSingle(),
    db
      .from("close_contact_emails")
      .select("contact_key,contact_name,contact_title,email,is_primary_contact,is_unsubscribed")
      .eq("close_lead_id", contact.close_lead_id)
      .neq("contact_key", contactKey)
      .order("is_primary_contact", { ascending: false })
      .order("contact_name", { ascending: true, nullsFirst: false })
      .limit(50),
  ]);

  if (leadRes.error || !leadRes.data) {
    return Response.json({ error: "Lead lookup failed." }, { status: 500 });
  }

  const lead = leadRes.data;
  const source = (lead.source_data && typeof lead.source_data === "object" ? lead.source_data : {}) as Record<string, unknown>;

  const rawCustom = source.custom && typeof source.custom === "object" ? (source.custom as Record<string, unknown>) : {};
  const customFields = Object.entries(rawCustom)
    .map(([key, val]) => ({ key, value: asString(val) }))
    .filter(item => item.value.length > 0)
    .sort((a, b) => a.key.localeCompare(b.key));

  const rawAddresses = Array.isArray(source.addresses) ? source.addresses : [];
  const addresses = rawAddresses
    .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
    .map(a => {
      const parts = [a.address_1, a.address_2, a.city, a.state, a.zipcode, a.country]
        .map(asString)
        .filter(Boolean);
      return { label: asString(a.label) || "Address", line: parts.join(", ") };
    })
    .filter(a => a.line.length > 0);

  const rawOpps = Array.isArray(source.opportunities) ? source.opportunities : [];
  const opportunities = rawOpps
    .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
    .map((o, idx) => ({
      id: asString(o.id) || `opp_${idx}`,
      status_label: asString(o.status_label) || "Unknown stage",
      status_type: asString(o.status_type).toLowerCase() || "active",
      pipeline_name: asString(o.pipeline_name),
      user_name: asString(o.user_name),
      contact_name: asString(o.contact_name),
      value_formatted: asString(o.value_formatted),
      confidence: typeof o.confidence === "number" ? o.confidence : null,
      note: asString(o.note),
      date_updated: asString(o.date_updated) || null,
    }))
    .sort((a, b) => (b.date_updated ?? "").localeCompare(a.date_updated ?? ""));

  const rawPhones = Array.isArray(contact.phones) ? contact.phones : [];
  const phones = rawPhones
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
    .map(p => ({
      phone: asString(p.phone_formatted) || asString(p.phone),
      type: asString(p.type),
      country: asString(p.country),
    }))
    .filter(p => p.phone.length > 0);

  const rawUrls = Array.isArray(contact.urls) ? contact.urls : [];
  const urls = rawUrls
    .filter((u): u is Record<string, unknown> => Boolean(u && typeof u === "object"))
    .map(u => ({ url: safeHttpUrl(u.url) ?? "", type: asString(u.type) }))
    .filter(u => u.url.length > 0);

  const payload: ContactDetailPayload = {
    contact: {
      contact_key: contact.contact_key,
      close_lead_id: contact.close_lead_id,
      close_contact_id: contact.close_contact_id,
      contact_name: contact.contact_name,
      first_name: contact.first_name,
      last_name: contact.last_name,
      contact_title: contact.contact_title,
      email: contact.email,
      email_type: contact.email_type,
      is_primary_contact: Boolean(contact.is_primary_contact),
      is_unsubscribed: Boolean(contact.is_unsubscribed),
      primary_phone: contact.primary_phone,
      phones,
      linkedin_url: safeHttpUrl(contact.linkedin_url),
      urls,
      contact_created_at: contact.contact_created_at,
      contact_updated_at: contact.contact_updated_at,
    },
    lead: {
      close_lead_id: lead.close_lead_id,
      company_name: lead.company_name,
      company_url: safeHttpUrl(lead.company_url),
      html_url: safeHttpUrl(lead.html_url),
      description: lead.description,
      lead_status: lead.lead_status,
      industry: lead.industry,
      referral_source: lead.referral_source,
      job_function: lead.job_function,
      seniority_level: lead.seniority_level,
      country: lead.country,
      city: lead.city,
      state: lead.state,
      created_by_name: lead.created_by_name,
      updated_by_name: lead.updated_by_name,
      date_created: asString(source.date_created) || null,
      date_updated: asString(source.date_updated) || null,
      last_synced_at: lead.last_synced_at,
      customFields,
      addresses,
      opportunities,
    },
    siblings: (siblingsRes.data ?? []).map(s => ({
      contact_key: s.contact_key,
      contact_name: s.contact_name,
      contact_title: s.contact_title,
      email: s.email,
      is_primary_contact: Boolean(s.is_primary_contact),
      is_unsubscribed: Boolean(s.is_unsubscribed),
    })),
  };

  return Response.json(payload, { headers: { "Cache-Control": "private, no-store" } });
}
