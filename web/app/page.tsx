import Link from "next/link";
import { requireMember } from "@/lib/auth";
import { AppShell } from "./shell";
import { Icon } from "./icons";
import { formatSchedule } from "@/lib/scheduling";

export const dynamic = "force-dynamic";

export default async function Page() {
  const { user, db } = await requireMember();
  const [{ data: campaigns, error }, { data: connection }] = await Promise.all([
    db
      .from("campaigns")
      .select("id,request_id,status,is_html,subject_template,expected_recipient_count,created_at,scheduled_at,timezone")
      .eq("created_by", user.id)
      .order("created_at", { ascending: false })
      .limit(100),
    db.from("outlook_connections").select("mailbox_email,status").eq("user_id", user.id).maybeSingle(),
  ]);

  const drafts = campaigns?.filter(c => c.status === "draft").length ?? 0;
  const active = campaigns?.filter(c => c.status === "scheduled" || c.status === "submitted").length ?? 0;
  const outlookActive = connection?.status === "active";

  return (
    <AppShell
      userEmail={user.email ?? ""}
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
          <strong className="kpi-val">{campaigns?.length ?? 0}</strong>
          <span className="kpi-sub">Latest 100</span>
        </div>

        <div className="kpi">
          <span className={`ic ${drafts > 0 ? "wait" : "n"}`}>
            <Icon name="edit" />
          </span>
          <span className="kpi-label">Drafts to review</span>
          <strong className="kpi-val">{drafts}</strong>
          <span className="kpi-sub">{drafts > 0 ? "Waiting for confirmation" : "All caught up"}</span>
        </div>

        <div className="kpi">
          <span className={`ic ${active > 0 ? "ok" : "n"}`}>
            <Icon name="circleCheck" />
          </span>
          <span className="kpi-label">Active sends</span>
          <strong className="kpi-val">{active}</strong>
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
                </tr>
              </thead>
              <tbody>
                {campaigns.map(c => (
                  <tr key={c.id} className="clickable">
                    <td className="campaign-subject">
                      <Link href={`/campaigns/${c.id}`}>{c.subject_template}</Link>
                      <small>
                        Created{" "}
                        {new Date(c.created_at).toLocaleDateString(undefined, {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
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
        <div className="panel-footer">
          Latest 100 campaigns. Submitted means accepted by Microsoft Graph; open a campaign for recipient-level status.
        </div>
      </section>
    </AppShell>
  );
}
