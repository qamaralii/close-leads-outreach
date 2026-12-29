import type { SupabaseClient } from "@supabase/supabase-js";

export const CONTACT_PAGE_SIZE = 6;
export const TABLE_PAGE_SIZES = [6, 10, 25, 50, 100] as const;
export type TablePageSize = (typeof TABLE_PAGE_SIZES)[number];
export const REVIEW_PAGE_SIZES = [8, 25, 50, 100] as const;
export type ReviewPageSize = (typeof REVIEW_PAGE_SIZES)[number];

export function parsePageSize<T extends number>(
  raw: string | number | null | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  const num = typeof raw === "number" ? raw : Number(raw ?? "");
  return (allowed as readonly number[]).includes(num) ? (num as T) : fallback;
}
export const MAX_BULK_SELECT = 1000;
export const contactSortColumns = { name: "name_sort", company: "company_sort", created: "close_created_at" } as const;
export type ContactSort = keyof typeof contactSortColumns;
export type SortDirection = "asc" | "desc";

export type ContactRow = {
  contact_key: string;
  close_lead_id: string;
  close_contact_id: string | null;
  contact_name: string | null;
  first_name: string | null;
  last_name: string | null;
  contact_title: string | null;
  company_name: string | null;
  email: string | null;
  email_type: string | null;
  is_primary_contact: boolean;
  is_unsubscribed: boolean;
  has_phone: boolean;
  primary_phone: string | null;
  linkedin_url: string | null;
  lead_status: string | null;
  industry: string | null;
  referral_source: string | null;
  job_function: string | null;
  seniority_level: string | null;
  country: string | null;
  city: string | null;
  state: string | null;
  created_by_name: string | null;
  has_opportunity: boolean;
  opportunity_count: number;
  active_opportunity_stage: string | null;
  opportunity_stages: string[];
  opportunity_status_types: string[];
  owners: string[];
  html_url: string | null;
  company_url: string | null;
  close_created_at: string | null;
};

export type DirectorySummary = { totalContacts: number; emailableContacts: number; totalCompanies: number };

export type DirectoryFacets = {
  lead_statuses: string[];
  opportunity_stages: string[];
  opportunity_status_types: string[];
  owners: string[];
  referral_sources: string[];
  job_functions: string[];
  seniority_levels: string[];
  industries: string[];
  countries: string[];
};

export const EMPTY_DIRECTORY_FACETS: DirectoryFacets = {
  lead_statuses: [],
  opportunity_stages: [],
  opportunity_status_types: [],
  owners: [],
  referral_sources: [],
  job_functions: [],
  seniority_levels: [],
  industries: [],
  countries: [],
};

export type InitialDirectory = {
  contacts: ContactRow[];
  count: number;
  summary: DirectorySummary | null;
  facets: DirectoryFacets | null;
};

export type CampaignLineageSummary = {
  source_campaign_id: string;
  source_subject: string;
  source_status: string;
  source_created_at: string;
  chain_depth: number;
  prior_email_count: number;
  prior_emails: string[];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseExcludeCampaignId(params: URLSearchParams): string | null {
  const raw = (params.get("excludeCampaign") ?? "").trim();
  return UUID_RE.test(raw) ? raw : null;
}

export function parseOnlyCampaignId(params: URLSearchParams): string | null {
  const raw = (params.get("onlyCampaign") ?? "").trim();
  return UUID_RE.test(raw) ? raw : null;
}

export type ContactFilters = {
  q: string;
  hasEmail: boolean;
  primaryOnly: boolean;
  hasPhone: boolean;
  hideUnsubscribed: boolean;
  hasOpportunity: "any" | "yes" | "no";
  title: string;
  leadStatus: string[];
  opportunityStage: string[];
  opportunityStatus: string[];
  owner: string[];
  referralSource: string[];
  jobFunction: string[];
  seniorityLevel: string[];
  industry: string[];
  country: string[];
};

export const EMPTY_CONTACT_FILTERS: ContactFilters = {
  q: "",
  hasEmail: false,
  primaryOnly: false,
  hasPhone: false,
  hideUnsubscribed: false,
  hasOpportunity: "any",
  title: "",
  leadStatus: [],
  opportunityStage: [],
  opportunityStatus: [],
  owner: [],
  referralSource: [],
  jobFunction: [],
  seniorityLevel: [],
  industry: [],
  country: [],
};

const DIRECTORY_SELECT_COLUMNS = [
  "contact_key",
  "close_lead_id",
  "close_contact_id",
  "company_name",
  "contact_name",
  "first_name",
  "last_name",
  "contact_title",
  "email",
  "email_type",
  "is_primary_contact",
  "is_unsubscribed",
  "has_phone",
  "primary_phone",
  "linkedin_url",
  "lead_status",
  "industry",
  "referral_source",
  "job_function",
  "seniority_level",
  "country",
  "city",
  "state",
  "created_by_name",
  "has_opportunity",
  "opportunity_count",
  "active_opportunity_stage",
  "opportunity_stages",
  "opportunity_status_types",
  "owners",
  "html_url",
  "company_url",
  "close_created_at",
  "name_sort",
  "company_sort",
].join(",");

function sanitizePattern(raw: string | null): string {
  return (raw ?? "").trim().slice(0, 100).replace(/[%_,().\\]/g, " ").trim();
}

function readMulti(params: URLSearchParams, key: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of params.getAll(key)) {
    const trimmed = raw.trim().slice(0, 120);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 50) break;
  }
  return out;
}

export function parseContactFilters(params: URLSearchParams): ContactFilters {
  const opp = params.get("hasOpp");
  return {
    q: sanitizePattern(params.get("q")),
    hasEmail: params.get("hasEmail") === "1",
    primaryOnly: params.get("primaryOnly") === "1",
    hasPhone: params.get("hasPhone") === "1",
    hideUnsubscribed: params.get("hideUnsubscribed") === "1",
    hasOpportunity: opp === "1" ? "yes" : opp === "0" ? "no" : "any",
    title: sanitizePattern(params.get("title")),
    leadStatus: readMulti(params, "status"),
    opportunityStage: readMulti(params, "oppStage"),
    opportunityStatus: readMulti(params, "oppStatus").map(v => v.toLowerCase()),
    owner: readMulti(params, "owner"),
    referralSource: readMulti(params, "referral"),
    jobFunction: readMulti(params, "jobFunction"),
    seniorityLevel: readMulti(params, "seniority"),
    industry: readMulti(params, "industry"),
    country: readMulti(params, "country"),
  };
}

export function serializeContactFilters(filters: ContactFilters, base?: URLSearchParams): URLSearchParams {
  const params = base ? new URLSearchParams(base) : new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.hasEmail) params.set("hasEmail", "1");
  if (filters.primaryOnly) params.set("primaryOnly", "1");
  if (filters.hasPhone) params.set("hasPhone", "1");
  if (filters.hideUnsubscribed) params.set("hideUnsubscribed", "1");
  if (filters.hasOpportunity === "yes") params.set("hasOpp", "1");
  else if (filters.hasOpportunity === "no") params.set("hasOpp", "0");
  if (filters.title.trim()) params.set("title", filters.title.trim());
  for (const v of filters.leadStatus) params.append("status", v);
  for (const v of filters.opportunityStage) params.append("oppStage", v);
  for (const v of filters.opportunityStatus) params.append("oppStatus", v);
  for (const v of filters.owner) params.append("owner", v);
  for (const v of filters.referralSource) params.append("referral", v);
  for (const v of filters.jobFunction) params.append("jobFunction", v);
  for (const v of filters.seniorityLevel) params.append("seniority", v);
  for (const v of filters.industry) params.append("industry", v);
  for (const v of filters.country) params.append("country", v);
  return params;
}

export function countActiveFilters(filters: ContactFilters, includeSearch = true): number {
  let total = 0;
  if (includeSearch && filters.q.trim()) total += 1;
  if (filters.hasEmail) total += 1;
  if (filters.primaryOnly) total += 1;
  if (filters.hasPhone) total += 1;
  if (filters.hideUnsubscribed) total += 1;
  if (filters.hasOpportunity !== "any") total += 1;
  if (filters.title.trim()) total += 1;
  total += filters.leadStatus.length;
  total += filters.opportunityStage.length;
  total += filters.opportunityStatus.length;
  total += filters.owner.length;
  total += filters.referralSource.length;
  total += filters.jobFunction.length;
  total += filters.seniorityLevel.length;
  total += filters.industry.length;
  total += filters.country.length;
  return total;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyContactFilters<Q extends Record<string, any>>(query: Q, filters: ContactFilters): Q {
  let next = query;
  if (filters.hasEmail) next = next.not("email", "is", null).neq("email", "");
  if (filters.primaryOnly) next = next.eq("is_primary_contact", true);
  if (filters.hasPhone) next = next.eq("has_phone", true);
  if (filters.hideUnsubscribed) next = next.eq("is_unsubscribed", false);
  if (filters.hasOpportunity === "yes") next = next.eq("has_opportunity", true);
  else if (filters.hasOpportunity === "no") next = next.eq("has_opportunity", false);
  if (filters.title) next = next.ilike("contact_title", `%${filters.title}%`);
  if (filters.leadStatus.length) next = next.in("lead_status", filters.leadStatus);
  if (filters.opportunityStage.length) next = next.overlaps("opportunity_stages", filters.opportunityStage);
  if (filters.opportunityStatus.length) next = next.overlaps("opportunity_status_types", filters.opportunityStatus);
  if (filters.owner.length) next = next.overlaps("owners", filters.owner);
  if (filters.referralSource.length) next = next.in("referral_source", filters.referralSource);
  if (filters.jobFunction.length) next = next.in("job_function", filters.jobFunction);
  if (filters.seniorityLevel.length) next = next.in("seniority_level", filters.seniorityLevel);
  if (filters.industry.length) next = next.in("industry", filters.industry);
  if (filters.country.length) next = next.in("country", filters.country);
  if (filters.q) {
    next = next.or(
      `company_name.ilike.%${filters.q}%,contact_name.ilike.%${filters.q}%,email.ilike.%${filters.q}%,contact_title.ilike.%${filters.q}%`,
    );
  }
  return next;
}

function resolveOrdering(params: URLSearchParams) {
  const sort = params.get("sort") ?? "name";
  const column = Object.prototype.hasOwnProperty.call(contactSortColumns, sort)
    ? contactSortColumns[sort as ContactSort]
    : contactSortColumns.name;
  const ascending = params.get("direction") !== "desc";
  return { column, ascending };
}

function baseDirectorySource(
  db: SupabaseClient,
  excludeCampaignId: string | null,
  onlyCampaignId: string | null,
  columns: string,
) {
  if (onlyCampaignId) {
    return db
      .rpc("close_contact_directory_only_campaign", { p_source_campaign_id: onlyCampaignId }, { count: "exact" })
      .select(columns);
  }
  if (excludeCampaignId) {
    return db
      .rpc("close_contact_directory_excluding_campaign", { p_source_campaign_id: excludeCampaignId }, { count: "exact" })
      .select(columns);
  }
  return db.from("close_contact_directory").select(columns, { count: "exact" });
}

export function contactDirectoryQuery(db: SupabaseClient, params: URLSearchParams) {
  const raw = Number(params.get("page") ?? 0);
  const page = Number.isSafeInteger(raw) && raw >= 0 ? Math.min(raw, 10000) : 0;
  const pageSize = parsePageSize(params.get("limit"), TABLE_PAGE_SIZES, CONTACT_PAGE_SIZE);
  const { column, ascending } = resolveOrdering(params);
  const filters = parseContactFilters(params);
  const excludeCampaignId = parseExcludeCampaignId(params);
  const onlyCampaignId = parseOnlyCampaignId(params);
  const query = applyContactFilters(
    baseDirectorySource(db, excludeCampaignId, onlyCampaignId, DIRECTORY_SELECT_COLUMNS),
    filters,
  );
  return query
    .order(column, { ascending, nullsFirst: false })
    .order("contact_key", { ascending: true })
    .range(page * pageSize, page * pageSize + pageSize - 1);
}

export function contactSelectionQuery(db: SupabaseClient, params: URLSearchParams) {
  const { column, ascending } = resolveOrdering(params);
  const filters = parseContactFilters(params);
  const excludeCampaignId = parseExcludeCampaignId(params);
  const onlyCampaignId = parseOnlyCampaignId(params);
  // Include sort columns in select so PostgREST RPC order() resolves cleanly.
  // Bulk selection always requires a non-empty email and never silently selects unsubscribed contacts.
  const query = applyContactFilters(
    baseDirectorySource(
      db,
      excludeCampaignId,
      onlyCampaignId,
      "contact_key,close_lead_id,contact_name,email,name_sort,company_sort,close_created_at",
    ),
    { ...filters, hasEmail: true, hideUnsubscribed: true },
  );
  return query
    .order(column, { ascending, nullsFirst: false })
    .order("contact_key", { ascending: true })
    .range(0, MAX_BULK_SELECT - 1);
}

export async function loadCampaignLineageSummary(
  db: SupabaseClient,
  sourceCampaignId: string,
): Promise<CampaignLineageSummary | null> {
  if (!UUID_RE.test(sourceCampaignId)) return null;
  const { data, error } = await db.rpc("get_campaign_lineage_summary", { p_source_campaign_id: sourceCampaignId });
  if (error || !data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (typeof obj.source_campaign_id !== "string") return null;
  return {
    source_campaign_id: obj.source_campaign_id,
    source_subject: typeof obj.source_subject === "string" ? obj.source_subject : "",
    source_status: typeof obj.source_status === "string" ? obj.source_status : "draft",
    source_created_at: typeof obj.source_created_at === "string" ? obj.source_created_at : "",
    chain_depth: typeof obj.chain_depth === "number" ? obj.chain_depth : 1,
    prior_email_count: typeof obj.prior_email_count === "number" ? obj.prior_email_count : 0,
    prior_emails: stringArray(obj.prior_emails).map(e => e.toLowerCase()),
  };
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
}

export async function loadDirectoryFacets(db: SupabaseClient): Promise<DirectoryFacets | null> {
  const { data, error } = await db.rpc("get_close_directory_facets");
  if (error || !data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  return {
    lead_statuses: stringArray(obj.lead_statuses),
    opportunity_stages: stringArray(obj.opportunity_stages),
    opportunity_status_types: stringArray(obj.opportunity_status_types),
    owners: stringArray(obj.owners),
    referral_sources: stringArray(obj.referral_sources),
    job_functions: stringArray(obj.job_functions),
    seniority_levels: stringArray(obj.seniority_levels),
    industries: stringArray(obj.industries),
    countries: stringArray(obj.countries),
  };
}

export async function loadContactDirectory(
  db: SupabaseClient,
  params: URLSearchParams,
  includeSummary = true,
  includeFacets = false,
): Promise<{
  data: ContactRow[] | null;
  count: number;
  summary: DirectorySummary | null;
  facets: DirectoryFacets | null;
  error: unknown;
}> {
  const [directory, totalContacts, emailableContacts, totalCompanies, facets] = await Promise.all([
    contactDirectoryQuery(db, params),
    includeSummary
      ? db.from("close_contact_directory").select("contact_key", { count: "exact", head: true })
      : Promise.resolve({ count: null, error: null }),
    includeSummary
      ? db.from("close_contact_directory").select("contact_key", { count: "exact", head: true }).not("email", "is", null).neq("email", "")
      : Promise.resolve({ count: null, error: null }),
    includeSummary
      ? db.from("close_leads").select("close_lead_id", { count: "exact", head: true })
      : Promise.resolve({ count: null, error: null }),
    includeFacets ? loadDirectoryFacets(db) : Promise.resolve(null),
  ]);
  const summary =
    includeSummary && !totalContacts.error && !emailableContacts.error && !totalCompanies.error
      ? {
          totalContacts: totalContacts.count ?? 0,
          emailableContacts: emailableContacts.count ?? 0,
          totalCompanies: totalCompanies.count ?? 0,
        }
      : null;
  return {
    data: (directory.data as unknown as ContactRow[] | null) ?? null,
    count: directory.count ?? 0,
    summary,
    facets,
    error: directory.error,
  };
}

export function pageRange(currentPage: number, totalPages: number): (number | "ellipsis")[] {
  const total = Math.max(1, Math.floor(totalPages));
  if (total <= 7) return Array.from({ length: total }, (_, i) => i);
  const current = Math.max(0, Math.min(total - 1, Math.floor(currentPage)));
  const picks = new Set<number>([0, total - 1, current]);
  if (current > 0) picks.add(current - 1);
  if (current < total - 1) picks.add(current + 1);
  if (current <= 2) {
    picks.add(1);
    picks.add(2);
    picks.add(3);
  }
  if (current >= total - 3) {
    picks.add(total - 4);
    picks.add(total - 3);
    picks.add(total - 2);
  }
  const sorted = [...picks].sort((a, b) => a - b);
  const result: (number | "ellipsis")[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const value = sorted[i];
    if (i > 0) {
      const gap = value - sorted[i - 1];
      if (gap === 2) result.push(sorted[i - 1] + 1);
      else if (gap > 2) result.push("ellipsis");
    }
    result.push(value);
  }
  return result;
}
