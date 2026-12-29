import type { SupabaseClient } from "@supabase/supabase-js";

export type PriorCampaignNode = {
  id: string;
  subject: string;
  status: string;
  created_at: string;
  wave: number;
};

export type PriorRecipientRow = {
  contact_key: string | null;
  close_lead_id: string;
  recipient_name: string | null;
  recipient_email: string;
  normalized_email: string;
  company_name: string | null;
  status: string;
  sent_at: string | null;
  campaign_id: string;
  campaign_subject: string;
  wave: number;
  send_count: number;
};

export type PriorRecipientsPayload = {
  campaigns: PriorCampaignNode[];
  recipients: PriorRecipientRow[];
};

export type RawLineageCampaign = {
  id: string;
  subject_template: string;
  status: string;
  created_at: string;
  source_campaign_id: string | null;
};

export type RawPriorRecipient = {
  campaign_id: string;
  close_lead_id: string;
  contact_key: string | null;
  recipient_name: string | null;
  recipient_email: string;
  normalized_email: string | null;
  company_name: string | null;
  status: string;
  submitted_at: string | null;
  due_at: string | null;
  created_at: string;
};

export function summarizePriorRecipients(
  orderedChainNewestFirst: RawLineageCampaign[],
  rawRecipients: RawPriorRecipient[],
): PriorRecipientsPayload {
  // Oldest ancestor is Wave 1, most recent source is Wave N.
  const chronological = [...orderedChainNewestFirst].reverse();
  const campaigns: PriorCampaignNode[] = chronological.map((c, idx) => ({
    id: c.id,
    subject: c.subject_template,
    status: c.status,
    created_at: c.created_at,
    wave: idx + 1,
  }));
  const campaignById = new Map(campaigns.map(c => [c.id, c]));

  const deduped = new Map<string, PriorRecipientRow>();
  for (const r of rawRecipients) {
    const norm = (r.normalized_email || r.recipient_email || "").trim().toLowerCase();
    if (!norm) continue;
    const camp = campaignById.get(r.campaign_id);
    if (!camp) continue;
    const sentAt = r.submitted_at || r.due_at || r.created_at || null;
    const existing = deduped.get(norm);
    if (!existing) {
      deduped.set(norm, {
        contact_key: r.contact_key,
        close_lead_id: r.close_lead_id,
        recipient_name: r.recipient_name,
        recipient_email: r.recipient_email,
        normalized_email: norm,
        company_name: r.company_name,
        status: r.status,
        sent_at: sentAt,
        campaign_id: camp.id,
        campaign_subject: camp.subject,
        wave: camp.wave,
        send_count: 1,
      });
    } else {
      const nextCount = existing.send_count + 1;
      const isNewer =
        camp.wave > existing.wave ||
        (camp.wave === existing.wave && (sentAt ?? "") > (existing.sent_at ?? ""));
      if (isNewer) {
        deduped.set(norm, {
          contact_key: r.contact_key || existing.contact_key,
          close_lead_id: r.close_lead_id || existing.close_lead_id,
          recipient_name: r.recipient_name || existing.recipient_name,
          recipient_email: r.recipient_email,
          normalized_email: norm,
          company_name: r.company_name || existing.company_name,
          status: r.status,
          sent_at: sentAt,
          campaign_id: camp.id,
          campaign_subject: camp.subject,
          wave: camp.wave,
          send_count: nextCount,
        });
      } else {
        existing.send_count = nextCount;
        if (!existing.contact_key && r.contact_key) existing.contact_key = r.contact_key;
      }
    }
  }

  const recipients = [...deduped.values()].sort((a, b) => {
    const timeDiff = (b.sent_at ?? "").localeCompare(a.sent_at ?? "");
    if (timeDiff !== 0) return timeDiff;
    return a.normalized_email.localeCompare(b.normalized_email);
  });

  return { campaigns, recipients };
}

export async function loadCampaignPriorRecipients(
  db: SupabaseClient,
  sourceCampaignId: string,
): Promise<PriorRecipientsPayload | null> {
  const chain: RawLineageCampaign[] = [];
  const seen = new Set<string>();
  let cursor: string | null = sourceCampaignId;

  while (cursor && chain.length < 50 && !seen.has(cursor)) {
    seen.add(cursor);
    const res = await db
      .from("campaigns")
      .select("id,subject_template,status,created_at,source_campaign_id")
      .eq("id", cursor)
      .maybeSingle();
    if (res.error) throw Error("Could not load campaign lineage.");
    const row = res.data as RawLineageCampaign | null;
    if (!row) break;
    chain.push(row);
    cursor = row.source_campaign_id;
  }

  if (!chain.length) return null;

  const campaignIds = chain.map(c => c.id);
  const rawRecipients: RawPriorRecipient[] = [];
  const pageSize = 1000;
  let offset = 0;
  while (offset < 20000) {
    const { data, error } = await db
      .from("campaign_recipients")
      .select(
        "campaign_id,close_lead_id,contact_key,recipient_name,recipient_email,normalized_email,company_name,status,submitted_at,due_at,created_at",
      )
      .in("campaign_id", campaignIds)
      .in("status", ["submitted", "queued", "sending"])
      .order("id", { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw Error("Could not load prior recipients.");
    const batch = (data ?? []) as RawPriorRecipient[];
    rawRecipients.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  return summarizePriorRecipients(chain, rawRecipients);
}
