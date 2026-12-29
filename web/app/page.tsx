import Link from "next/link";
import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth";
import { parsePageSize, TABLE_PAGE_SIZES } from "@/lib/contact-directory";
import { AppShell } from "./shell";
import { Icon } from "./icons";
import { formatSchedule } from "@/lib/scheduling";
import {
  CampaignsTable,
  type CampaignFormatFilter,
  type CampaignListRow,
  type CampaignSortOption,
  type CampaignStatusFilter,
} from "./campaigns-table";

export const dynamic = "force-dynamic";

function parseStatus(raw: string | undefined): CampaignStatusFilter {
  return raw === "draft" || raw === "scheduled" || raw === "submitted" ? raw : "all";
}

function parseFormat(raw: string | undefined): CampaignFormatFilter {
  return raw === "html" || raw === "plain" ? raw : "all";
}

function parseSort(raw: string | undefined): CampaignSortOption {
  return raw === "oldest" || raw === "recipients" || raw === "subject" ? raw : "newest";
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    page?: string;
    limit?: string;
    q?: string;
    status?: string;
    format?: string;
    sort?: string;
  }>;
}) {
  const [{ user, db, isAdmin }, query] = await Promise.all([requireMember(), searchParams]);
  const raw = Number(query.page ?? 1);
  const pageNum = Number.isSafeInteger(raw) && raw >= 1 ? Math.min(raw, 10000) : 1;
  const pageSize = parsePageSize(query.limit, TABLE_PAGE_SIZES, 6);
  const statusFilter = parseStatus(query.status);
  const formatFilter = parseFormat(query.format);
  const sortOption = parseSort(query.sort);
  const searchRaw = (query.q ?? "").trim().slice(0, 100);
  const searchSanitized = searchRaw.replace(/[%_,().\\]/g, " ").trim();
  const pageIndex = pageNum - 1;
  const hasFilters = Boolean(searchSanitized || statusFilter !== "all" || formatFilter !== "all");

  let listQuery = db
    .from("campaigns")
    .select("id,request_id,status,is_html,subject_template,expected_recipient_count,created_at,scheduled_at,timezone", {
      count: "exact",
    })
    .eq("created_by", user.id);

  if (statusFilter !== "all") listQuery = listQuery.eq("status", statusFilter);
  if (formatFilter === "html") listQuery = listQuery.eq("is_html", true);
  else if (formatFilter === "plain") listQuery = listQuery.eq("is_html", false);
  if (searchSanitized) listQuery = listQuery.ilike("subject_template", `%${searchSanitized}%`);

  if (sortOption === "oldest") listQuery = listQuery.order("created_at", { ascending: true });
  else if (sortOption === "recipients") listQuery = listQuery.order("expected_recipient_count", { ascending: false }).order("created_at", { ascending: false });
  else if (sortOption === "subject") listQuery = listQuery.order("subject_template", { ascending: true }).order("created_at", { ascending: false });
  else listQuery = listQuery.order("created_at", { ascending: false });

  const [campaignsRes, totalAllRes, draftsRes, activeRes, connectionRes] = await Promise.all([
    listQuery.range(pageIndex * pageSize, pageIndex * pageSize + pageSize - 1),
    db.from("campaigns").select("id", { count: "exact", head: true }).eq("created_by", user.id),
    db.from("campaigns").select("id", { count: "exact", head: true }).eq("created_by", user.id).eq("status", "draft"),
    db
      .from("campaigns")
      .select("id", { count: "exact", head: true })
      .eq("created_by", user.id)
      .in("status", ["scheduled", "submitted"]),
    db.from("outlook_connections").select("mailbox_email,status").eq("user_id", user.id).maybeSingle(),
  ]);

  const { data: campaigns, count, error } = campaignsRes;
  const matchingCount = count ?? campaigns?.length ?? 0;
  const totalAll = totalAllRes.count ?? matchingCount;
  const totalPages = Math.max(1, Math.ceil(matchingCount / pageSize));
  if (pageNum > totalPages) {
    const params = new URLSearchParams();
    if (totalPages > 1) params.set("page", String(totalPages));
    if (pageSize !== 6) params.set("limit", String(pageSize));
    if (searchRaw) params.set("q", searchRaw);
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (formatFilter !== "all") params.set("format", formatFilter);
    if (sortOption !== "newest") params.set("sort", sortOption);
    const qs = params.toString();
    redirect(qs ? `/?${qs}` : "/");
  }

  const drafts = draftsRes.count ?? 0;
  const active = activeRes.count ?? 0;
  const connection = connectionRes.data;
  const outlookActive = connection?.status === "active";
  const startRow = matchingCount === 0 ? 0 : pageIndex * pageSize + 1;
  const endRow = Math.min(matchingCount, pageIndex * pageSize + (campaigns?.length ?? 0));

  const rows: CampaignListRow[] = (campaigns ?? []).map(c => ({
    id: c.id,
    status: c.status,
    is_html: Boolean(c.is_html),
    subject_template: c.subject_template,
    expected_recipient_count: c.expected_recipient_count,
    created_at: c.created_at,
    scheduled_at: c.scheduled_at,
    timezone: c.timezone,
    scheduled_label: c.scheduled_at && c.timezone ? formatSchedule(c.scheduled_at, c.timezone) : null,
  }));

  return (
    <AppShell
      userEmail={user.email ?? ""}
      isAdmin={isAdmin}
      crumbs={[{ label: "Campaigns" }]}
      draftCount={drafts}
      outlookConnected={outlookActive}
    >
      <div className="page-head">
        <div>
          <h1>Campaigns</h1>
          <p>Compose personalized outreach, review every message, and track delivery from Outlook.</p>
        </div>
        <Link className="button" href="/compose">
          <Icon name="plus" size={16} />
          New campaign
        </Link>
      </div>

      <div className="kpis">
        <Link className="kpi" href={pageSize !== 6 ? `/?limit=${pageSize}` : "/"}>
          <span className="ic n">
            <Icon name="send" />
          </span>
          <span className="kpi-label">Total campaigns</span>
          <strong className="kpi-val">{totalAll.toLocaleString()}</strong>
          <span className="kpi-sub">All time</span>
        </Link>

        <Link className="kpi" href={pageSize !== 6 ? `/?status=draft&limit=${pageSize}` : "/?status=draft"}>
          <span className={`ic ${drafts > 0 ? "wait" : "n"}`}>
            <Icon name="edit" />
          </span>
          <span className="kpi-label">Drafts to review</span>
          <strong className="kpi-val">{drafts.toLocaleString()}</strong>
          <span className="kpi-sub">{drafts > 0 ? "Click to filter drafts" : "All caught up"}</span>
        </Link>

        <Link className="kpi" href={pageSize !== 6 ? `/?status=submitted&limit=${pageSize}` : "/?status=submitted"}>
          <span className={`ic ${active > 0 ? "ok" : "n"}`}>
            <Icon name="circleCheck" />
          </span>
          <span className="kpi-label">Active sends</span>
          <strong className="kpi-val">{active.toLocaleString()}</strong>
          <span className="kpi-sub">Scheduled or submitted</span>
        </Link>

        <Link className="kpi" href="/settings/outlook">
          <span className={`ic ${outlookActive ? "ok" : "wait"}`}>
            <Icon name="mail" />
          </span>
          <span className="kpi-label">Sending mailbox</span>
          <strong className="kpi-val kpi-val-sm" title={connection?.mailbox_email || "Not connected"}>
            {connection?.mailbox_email || "Connect Outlook"}
          </strong>
          <span className="kpi-sub">
            <span className={`status-dot ${outlookActive ? "is-ok" : "is-off"}`} />
            {outlookActive ? "Active · Manage" : "Setup required"}
          </span>
        </Link>
      </div>

      <section className="card flush" aria-label="Your campaigns">
        <div className="panel-title">
          <div>
            <h2>Recent campaigns</h2>
            <p>Click any campaign or press ↑/↓ + Enter to open, D to duplicate, / to search, or N for new.</p>
          </div>
          {totalAll > 0 && (
            <span className="tag">
              {matchingCount === 0
                ? "0 matching"
                : hasFilters
                  ? `Showing ${startRow.toLocaleString()}–${endRow.toLocaleString()} of ${matchingCount.toLocaleString()} matching`
                  : `Showing ${startRow.toLocaleString()}–${endRow.toLocaleString()} of ${totalAll.toLocaleString()}`}
            </span>
          )}
        </div>
        {error && (
          <p className="error" style={{ margin: "16px 22px" }}>
            Could not load campaigns.
          </p>
        )}
        {totalAll > 0 && (
          <CampaignsTable
            campaigns={rows}
            pageNum={pageNum}
            pageSize={pageSize}
            hasExplicitLimit={Boolean(query.limit)}
            totalCampaigns={matchingCount}
            initialSearch={searchRaw}
            statusFilter={statusFilter}
            formatFilter={formatFilter}
            sortOption={sortOption}
          />
        )}
        {totalAll === 0 && !error && (
          <div className="empty-state">
            <h2>Start your first outreach campaign</h2>
            <p>Select contacts from Close, craft a plain-text or rich HTML email, and review every recipient before sending.</p>
            <Link className="button" href="/compose">
              <Icon name="plus" size={16} />
              Create a campaign
            </Link>
          </div>
        )}
      </section>
    </AppShell>
  );
}
