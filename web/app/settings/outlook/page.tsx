import { requireMember } from "@/lib/auth";
import { adminClient } from "@/lib/supabase";
import { cancel, checkConnection, connect, disconnect, retryCleanup } from "./actions";
import { AppShell } from "../../shell";
import { Icon } from "../../icons";
import { SubmitButton } from "../../submit-button";

const notices: Record<string, string> = {
  connected: "Outlook connected. New previews will use the mailbox shown below.",
  disconnected: "Disconnected locally. Future sends are blocked; an email already being dispatched may still complete.",
  start_failed: "Could not start authorization. Wait 30 seconds and retry. If this continues, ask your administrator to check the Outlook configuration.",
  callback_failed: "Authorization was cancelled, expired, superseded, or could not be verified. Retry the callback after a temporary error, or start a new connection.",
  save_failed: "Could not save your change. Refresh to check the connection before retrying.",
  verified: "The saved Outlook account and sender address were verified successfully.",
  check_failed: "Could not verify the saved connection. It may need reconnecting, or the provider may be temporarily unavailable.",
  cleanup_done: "Cleanup processed. Any remaining accounts are listed below.",
  cleanup_failed: "Some provider accounts could not be disabled. Retry cleanup; they cannot be selected for new sends in this app.",
};

export default async function Page({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const { user, db, isAdmin } = await requireMember();
  const admin = adminClient();
  const [connection, attempt, cleanup, { notice }] = await Promise.all([
    db.from("outlook_connections").select("mailbox_email,status,verified_at").eq("user_id", user.id).maybeSingle(),
    admin.from("outlook_auth_attempts").select("id,expires_at").eq("user_id", user.id).eq("status", "pending").maybeSingle(),
    admin.from("outlook_account_cleanup").select("account_id", { count: "exact", head: true }).eq("user_id", user.id).is("completed_at", null),
    searchParams,
  ]);

  const failed = connection.error || attempt.error || cleanup.error;
  const c = connection.data;
  const isActive = c?.status === "active";
  const negativeNotice = notice?.includes("failed");

  return (
    <AppShell
      userEmail={user.email ?? ""}
      isAdmin={isAdmin}
      crumbs={[{ label: "Campaigns", href: "/" }, { label: "Outlook connection" }]}
      outlookConnected={isActive}
    >
      <div className="page-head">
        <div>
          <h1>Outlook connection</h1>
          <p>Connect and verify the Microsoft mailbox used to send your outreach campaigns.</p>
        </div>
      </div>

      <div className="settings-layout">
        <aside className="card settings-aside">
          <span className={`ic ${isActive ? "ok" : ""}`} style={{ marginBottom: 14 }}>
            <Icon name="mail" />
          </span>
          <h2>One verified sender</h2>
          <p className="muted">
            Every campaign freezes a snapshot of the mailbox you reviewed. Changing accounts never silently switches an existing campaign’s sender.
          </p>
          <dl>
            <div>
              <dt>App account</dt>
              <dd>{user.email}</dd>
            </div>
            <div>
              <dt>Provider</dt>
              <dd>Microsoft Outlook (OAuth2)</dd>
            </div>
            <div>
              <dt>Status</dt>
              <dd>
                <span className={`badge badge-${c?.status || "inactive"}`}>{c?.status || "Not connected"}</span>
              </dd>
            </div>
          </dl>
        </aside>

        <section className="card">
          <div className="card-head">
            <div>
              <span className="card-label">Sending account</span>
              <h2>{c ? "Connected mailbox" : "Connect your mailbox"}</h2>
            </div>
            <span className={`badge badge-${c?.status || "inactive"}`}>{c?.status || "Not connected"}</span>
          </div>

          <p className="muted">
            Your Outlook address may differ from your app login email. Microsoft Graph verifies the mailbox and supplies the read-only sender address.
          </p>

          {notice && notices[notice] && (
            <p className={negativeNotice ? "error" : "notice notice-success"} role={negativeNotice ? "alert" : "status"}>
              {notices[notice]}
            </p>
          )}

          {failed ? (
            <p className="error" role="alert">
              Could not load connection settings. Check that the self-service database migration has been applied.
            </p>
          ) : (
            <>
              <div className="mailbox-card">
                <div className="row" style={{ gap: 8 }}>
                  <span className={`status-dot ${isActive ? "is-ok" : "is-off"}`} />
                  <span className="card-label" style={{ margin: 0 }}>Mailbox</span>
                </div>
                <strong>{c?.mailbox_email || "No mailbox connected"}</strong>
                <small>
                  {c
                    ? `Last verified ${new Date(c.verified_at).toLocaleString()}`
                    : "Connect Outlook before creating a campaign preview."}
                </small>
              </div>

              {attempt.data && (
                <p className="notice">
                  Authorization {Date.parse(attempt.data.expires_at) > Date.now() ? "in progress" : "expired"}. Complete it in the original tab, cancel it, or start again.
                </p>
              )}

              <div className="row">
                <form action={connect}>
                  <SubmitButton pendingLabel="Opening Microsoft…">
                    {c ? "Reconnect Outlook" : "Connect Outlook"}
                  </SubmitButton>
                </form>
                {isActive && (
                  <form action={checkConnection}>
                    <SubmitButton className="secondary" pendingLabel="Checking…">
                      Check connection
                    </SubmitButton>
                  </form>
                )}
                {attempt.data && (
                  <form action={cancel}>
                    <SubmitButton className="secondary" pendingLabel="Cancelling…">
                      Cancel authorization
                    </SubmitButton>
                  </form>
                )}
              </div>

              {isActive && (
                <form className="settings-block" action={disconnect}>
                  <h3>Disconnect mailbox</h3>
                  <p className="muted">
                    Disconnecting blocks future sends immediately. Any email already being dispatched may still complete.
                  </p>
                  <SubmitButton className="danger" pendingLabel="Disconnecting…">
                    Disconnect Outlook
                  </SubmitButton>
                </form>
              )}

              {!!cleanup.count && (
                <aside className="warning" style={{ marginTop: 18 }}>
                  <strong>Provider cleanup needed</strong>
                  <p style={{ margin: "6px 0 12px" }}>
                    {cleanup.count} replaced or cancelled provider account(s) need cleanup. Local sending through these accounts is already blocked.
                  </p>
                  <form action={retryCleanup}>
                    <SubmitButton className="secondary" pendingLabel="Cleaning up…">
                      Retry provider cleanup
                    </SubmitButton>
                  </form>
                </aside>
              )}

              <p className="field-help" style={{ marginTop: 18 }}>
                Reconnecting preserves campaign history. If your sending account changes, create a new reviewed preview for unsent messages.
              </p>
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
