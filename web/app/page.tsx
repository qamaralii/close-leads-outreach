import Link from "next/link";
import { redirect } from "next/navigation";
import { requireMember } from "@/lib/auth";
import { pageRange } from "@/lib/contact-directory";
import { AppShell } from "./shell";
import { Icon } from "./icons";
import { formatSchedule } from "@/lib/scheduling";
import { DeleteDraftButton, DuplicateCampaignButton } from "./campaign-actions";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 6;

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const [{ user, db, isAdmin }, query] = await Promise.all([requireMember(), searchParams]);
  const raw = Number(query.page ?? 1);
  const pageNum = Number.isSafeInteger(raw) && raw >= 1 ? Math.min(raw, 10000) : 1;
  const pageIndex = pageNum - 1;

  const [campaignsRes, draftsRes, activeRes, connectionRes] = await Promise.all([
    db
      .from("campaigns")
      .select("id,request_id,status,is_html,subject_template,expected_recipient_count,created_at,scheduled_at,timezone", {
        count: "exact",
      })
      .eq("created_by", user.id)
      .order("created_at", { ascending: false })
      .range(pageIndex * PAGE_SIZE, pageIndex * PAGE_SIZE + PAGE_SIZE - 1),
    db.from("campaigns").select("id", { count: "exact", head: true }).eq("created_by", user.id).eq("status", "draft"),
    db
      .from("campaigns")
      .select("id", { count: "exact", head: true })
      .eq("created_by", user.id)
      .in("status", ["scheduled", "submitted"]),
    db.from("outlook_connections").select("mailbox_email,status").eq("user_id", user.id).maybeSingle(),
  ]);

  const { data: campaigns, count, error } = campaignsRes;
  const totalCampaigns = count ?? campaigns?.length ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCampaigns / PAGE_SIZE));
  if (pageNum > totalPages) redirect(totalPages > 1 ? `/?page=${totalPages}` : "/");

  const drafts = draftsRes.count ?? 0;
  const active = activeRes.count ?? 0;
  const connection = connectionRes.data;
  const outlookActive = connection?.status === "active";
  const pages = pageRange(pageIndex, totalPages);
  const startRow = totalCampaigns === 0 ? 0 : pageIndex * PAGE_SIZE + 1;
  const endRow = Math.min(totalCampaigns, pageIndex * PAGE_SIZE + (campaigns?.length ?? 0));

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
        <div className="kpi">
          <span className="ic n">
            <Icon name="send" />
          </span>
          <span className="kpi-label">Total campaigns</span>
          <strong className="kpi-val">{totalCampaigns.toLocaleString()}</strong>
          <span className="kpi-sub">All time</span>
        </div>

        <div className="kpi">
          <span className={`ic ${drafts > 0 ? "wait" : "n"}`}>
            <Icon name="edit" />
          </span>
          <span className="kpi-label">Drafts to review</span>
          <strong className="kpi-val">{drafts.toLocaleString()}</strong>
          <span className="kpi-sub">{drafts > 0 ? "Waiting for confirmation" : "All caught up"}</span>
        </div>

        <div className="kpi">
          <span className={`ic ${active > 0 ? "ok" : "n"}`}>
            <Icon name="circleCheck" />
          </span>
          <span className="kpi-label">Active sends</span>
          <strong className="kpi-val">{active.toLocaleString()}</strong>
          <span className="kpi-sub">Scheduled or submitted</span>
        </div>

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
            <p>Click any campaign to inspect personalized messages, manage schedules, or check outcomes.</p>
          </div>
          {totalCampaigns > 0 && (
            <span className="tag">
              Showing {startRow.toLocaleString()}–{endRow.toLocaleString()} of {totalCampaigns.toLocaleString()}
            </span>
          )}
        </div>
        {error && (
          <p className="error" style={{ margin: "16px 22px" }}>
            Could not load campaigns.
          </p>
        )}
        {!!campaigns?.length && (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Recent campaigns">
            <table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Format</th>
                  <th>Status</th>
                  <th className="num">Recipients</th>
                  <th>Scheduled start</th>
                  <th className="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map(c => (
                  <tr key={c.id} className="clickable">
                    <td className="campaign-subject">
                      <Link
                        href={
                          c.status === "draft" && c.expected_recipient_count === 0
                            ? `/campaigns/${c.id}/edit`
                            : `/campaigns/${c.id}`
                        }
                      >
                        {c.subject_template}
                      </Link>
                      <small>
                        Created{" "}
                        {new Date(c.created_at).toLocaleDateString(undefined, {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                        {c.status === "draft" && c.expected_recipient_count === 0 ? " · Needs recipients" : ""}
                      </small>
                    </td>
                    <td>
                      <span className={`tag${c.is_html ? " tag-brand" : ""}`}>{c.is_html ? "HTML" : "Plain"}</span>
                    </td>
                    <td>
                      <span className={`badge badge-${c.status}`}>{c.status}</span>
                    </td>
                    <td className="num">
                      <strong>{c.expected_recipient_count.toLocaleString()}</strong>
                    </td>
                    <td>
                      {c.scheduled_at && c.timezone ? (
                        <>
                          <span>{formatSchedule(c.scheduled_at, c.timezone)}</span>
                          <small className="contact-email">{c.timezone.replaceAll("_", " ")}</small>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num">
                      <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                        <DuplicateCampaignButton campaignId={c.id} compact />
                        {c.status === "draft" && (
                          <DeleteDraftButton campaignId={c.id} subject={c.subject_template} compact />
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!campaigns?.length && !error && (
          <div className="empty-state">
            <h2>Start your first outreach campaign</h2>
            <p>Select contacts from Close, craft a plain-text or rich HTML email, and review every recipient before sending.</p>
            <Link className="button" href="/compose">
              <Icon name="plus" size={16} />
              Create a campaign
            </Link>
          </div>
        )}
        {totalPages > 1 ? (
          <div className="pagination">
            <span>
              Page {pageNum} of {totalPages} · Submitted means accepted by Microsoft Graph
            </span>
            <nav className="pagination-pages" aria-label="Campaign pages">
              {pageNum > 1 ? (
                <Link className="button secondary" href={pageNum === 2 ? "/" : `/?page=${pageNum - 1}`}>
                  Previous
                </Link>
              ) : (
                <span className="button secondary disabled" aria-disabled="true">
                  Previous
                </span>
              )}
              {pages.map((entry, idx) =>
                entry === "ellipsis" ? (
                  <span key={`e-${idx}`} className="page-ellipsis" aria-hidden="true">
                    …
                  </span>
                ) : entry === pageIndex ? (
                  <span key={entry} className="button page-current" aria-current="page">
                    {entry + 1}
                  </span>
                ) : (
                  <Link
                    key={entry}
                    className="button secondary"
                    href={entry === 0 ? "/" : `/?page=${entry + 1}`}
                    aria-label={`Page ${entry + 1}`}
                  >
                    {entry + 1}
                  </Link>
                ),
              )}
              {pageNum < totalPages ? (
                <Link className="button secondary" href={`/?page=${pageNum + 1}`}>
                  Next
                </Link>
              ) : (
                <span className="button secondary disabled" aria-disabled="true">
                  Next
                </span>
              )}
            </nav>
          </div>
        ) : (
          <div className="panel-footer">
            Submitted means accepted by Microsoft Graph; open a campaign for recipient-level status.
          </div>
        )}
      </section>
    </AppShell>
  );
}
