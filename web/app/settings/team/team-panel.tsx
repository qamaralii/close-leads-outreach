"use client";

import { useActionState, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { pageRange, TABLE_PAGE_SIZES, type TablePageSize } from "@/lib/contact-directory";
import { hasOpenDialog, isTypingTarget, readStoredPageSize, writeStoredPageSize } from "@/lib/keyboard";
import { formatCredentialsText, generateStrongPassword, type TeamRole } from "@/lib/team";
import { inviteMember, resetMemberPassword, sendResetLink, updateMemberAccess, type InviteMemberResult } from "./actions";
import { Icon } from "../../icons";
import { SelectMenu } from "../../select-menu";

export type TeamMemberRow = {
  user_id: string;
  email: string;
  role: TeamRole;
  is_active: boolean;
  created_at: string;
  outlook_email: string | null;
  outlook_active: boolean;
};

const TEAM_PAGE_SIZE = 6;

function initialsOf(email: string) {
  return (
    email
      .split(/[@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0]!.toUpperCase())
      .join("") || "?"
  );
}

export function TeamPanel({ members, currentUserId }: { members: TeamMemberRow[]; currentUserId: string }) {
  const router = useRouter();
  const [inviteState, inviteAction, inviting] = useActionState<InviteMemberResult | null, FormData>(inviteMember, null);
  const [newPassword, setNewPassword] = useState("");
  const [copiedNew, setCopiedNew] = useState(false);
  const [copiedCard, setCopiedCard] = useState(false);
  const [dismissedCreated, setDismissedCreated] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<TablePageSize>(TEAM_PAGE_SIZE);
  const [activeRowIndex, setActiveRowIndex] = useState(-1);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [resetTarget, setResetTarget] = useState<TeamMemberRow | null>(null);
  const [resetPwd, setResetPwd] = useState("");
  const [copiedReset, setCopiedReset] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    setPageSize(readStoredPageSize("outreach:pageSize:team", TABLE_PAGE_SIZES, TEAM_PAGE_SIZE));
  }, []);

  useEffect(() => {
    if (inviteState?.ok) {
      formRef.current?.reset();
      setNewPassword("");
      setDismissedCreated(false);
      router.refresh();
    }
  }, [inviteState, router]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members.filter(m => {
      if (statusFilter === "active" && !m.is_active) return false;
      if (statusFilter === "inactive" && m.is_active) return false;
      if (q && !m.email.toLowerCase().includes(q) && !(m.outlook_email?.toLowerCase().includes(q) ?? false)) return false;
      return true;
    });
  }, [members, search, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages - 1);
  const visible = filtered.slice(safePage * pageSize, safePage * pageSize + pageSize);
  const pages = pageRange(safePage, totalPages);

  useEffect(() => {
    setActiveRowIndex(-1);
  }, [safePage, pageSize, search, statusFilter]);

  useEffect(() => {
    if (activeRowIndex >= 0) rowRefs.current[activeRowIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeRowIndex]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape" && isTypingTarget(event.target)) {
        (event.target as HTMLElement).blur();
        return;
      }
      if (isTypingTarget(event.target) || hasOpenDialog()) return;
      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
      } else if ((event.key === "ArrowDown" || event.key === "j") && visible.length > 0) {
        event.preventDefault();
        setActiveRowIndex(prev => (prev < 0 ? 0 : Math.min(visible.length - 1, prev + 1)));
      } else if ((event.key === "ArrowUp" || event.key === "k") && visible.length > 0) {
        event.preventDefault();
        setActiveRowIndex(prev => (prev <= 0 ? 0 : prev - 1));
      } else if (event.key === "ArrowRight" && safePage + 1 < totalPages) {
        event.preventDefault();
        setPage(safePage + 1);
      } else if (event.key === "ArrowLeft" && safePage > 0) {
        event.preventDefault();
        setPage(safePage - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [safePage, totalPages, visible.length]);

  function changePageSize(nextRaw: string) {
    const next = Number(nextRaw) as TablePageSize;
    writeStoredPageSize("outreach:pageSize:team", next);
    setPageSize(next);
    setPage(0);
  }

  async function copy(text: string, onDone: () => void) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      onDone();
    } catch {
      /* ignore clipboard denial */
    }
  }

  function handleRoleChange(member: TeamMemberRow, nextRole: TeamRole) {
    if (nextRole === member.role) return;
    setBusyId(member.user_id);
    setBanner(null);
    startTransition(async () => {
      const res = await updateMemberAccess({ userId: member.user_id, role: nextRole, isActive: member.is_active });
      setBusyId(null);
      if (!res.ok) {
        setBanner({ ok: false, text: res.error });
        return;
      }
      setBanner({ ok: true, text: `Updated ${member.email} to ${nextRole}.` });
      router.refresh();
    });
  }

  function handleToggleActive(member: TeamMemberRow, nextActive: boolean) {
    setBusyId(member.user_id);
    setBanner(null);
    startTransition(async () => {
      const res = await updateMemberAccess({ userId: member.user_id, role: member.role, isActive: nextActive });
      setBusyId(null);
      if (!res.ok) {
        setBanner({ ok: false, text: res.error });
        return;
      }
      setBanner({
        ok: true,
        text: nextActive
          ? `Reactivated ${member.email}. They can sign in again.`
          : `Deactivated ${member.email}. They can no longer access Outreach.`,
      });
      router.refresh();
    });
  }

  function handleSendResetLink(member: TeamMemberRow) {
    setBusyId(member.user_id);
    setBanner(null);
    startTransition(async () => {
      const res = await sendResetLink({ email: member.email });
      setBusyId(null);
      if (!res.ok) {
        setBanner({ ok: false, text: res.error });
        return;
      }
      setBanner({ ok: true, text: res.message || `Password reset link sent to ${member.email}.` });
    });
  }

  function handleResetSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    const target = resetTarget;
    const passwordValue = resetPwd;
    startTransition(async () => {
      const res = await resetMemberPassword({ userId: target.user_id, password: passwordValue });
      if (!res.ok) {
        setResetError(res.error);
        return;
      }
      setResetTarget(null);
      setResetPwd("");
      setBanner({ ok: true, text: `Password updated for ${target.email}. Share the new password securely.` });
      router.refresh();
    });
  }

  const activeCount = members.filter(m => m.is_active).length;

  return (
    <div>
      {inviteState?.ok && !dismissedCreated && (
        <section className="card" style={{ borderColor: "#bddac0", background: "var(--success-soft)" }} role="status">
          <div className="card-head" style={{ marginBottom: 10 }}>
            <div>
              <span className="card-label" style={{ color: "var(--success)" }}>Account ready</span>
              <h2>{inviteState.created.email} can sign in immediately</h2>
            </div>
            <div className="row">
              <button
                type="button"
                className="small"
                onClick={() =>
                  void copy(formatCredentialsText(inviteState.created), () => {
                    setCopiedCard(true);
                    setTimeout(() => setCopiedCard(false), 2000);
                  })
                }
              >
                {copiedCard ? "Copied!" : "Copy login details"}
              </button>
              <button type="button" className="secondary small" onClick={() => setDismissedCreated(true)}>
                Dismiss
              </button>
            </div>
          </div>
          <dl className="envelope-grid">
            <dt>Login URL</dt>
            <dd><code>{inviteState.created.appUrl}/login</code></dd>
            <dt>Email</dt>
            <dd><code>{inviteState.created.email}</code></dd>
            <dt>Temporary password</dt>
            <dd><code>{inviteState.created.password}</code></dd>
          </dl>
          <p className="field-help" style={{ marginTop: 10 }}>
            Copy and share these credentials securely now—passwords are not shown again after you leave this page.
          </p>
        </section>
      )}

      <details className="disclosure" open={!inviteState?.ok}>
        <summary>
          <span className="disclosure-title">
            <Icon name="plus" size={16} />
            <span>Invite a new account</span>
          </span>
          <span className="tag tag-brand">Direct password provisioning</span>
        </summary>
        <div className="disclosure-body">
          <form ref={formRef} action={inviteAction}>
            <div className="team-form-grid">
              <label>
                Work email
                <input name="email" type="email" required maxLength={254} placeholder="teammate@intugle.ai" />
              </label>
              <div className="filter-field" style={{ marginBottom: 14 }}>
                <span className="filter-field-label" style={{ color: "var(--text)", fontSize: 13.5 }}>Role</span>
                <SelectMenu<TeamRole>
                  name="role"
                  ariaLabel="Role"
                  defaultValue="member"
                  options={[
                    { value: "member", label: "Member", hint: "Compose & send campaigns" },
                    { value: "admin", label: "Admin", hint: "Campaigns + invite & manage team" },
                  ]}
                />
              </div>
              <label className="team-pwd-col">
                Temporary password <span className="muted" style={{ fontWeight: 400 }}>(min 12 chars)</span>
                <div className="pwd-field">
                  <input
                    name="password"
                    type="text"
                    required
                    minLength={12}
                    maxLength={128}
                    autoComplete="off"
                    value={newPassword}
                    onChange={e => setNewPassword(e.target.value)}
                    placeholder="Generate or type a strong password"
                    className="code-input"
                  />
                  <button
                    type="button"
                    className="secondary small"
                    onClick={() => setNewPassword(generateStrongPassword(16))}
                  >
                    Generate
                  </button>
                  {newPassword && (
                    <button
                      type="button"
                      className="secondary small"
                      onClick={() =>
                        void copy(newPassword, () => {
                          setCopiedNew(true);
                          setTimeout(() => setCopiedNew(false), 1800);
                        })
                      }
                    >
                      {copiedNew ? "Copied" : "Copy"}
                    </button>
                  )}
                </div>
              </label>
            </div>
            {inviteState && !inviteState.ok && (
              <p className="error" role="alert">
                {inviteState.error}
              </p>
            )}
            <div className="row" style={{ marginTop: 6 }}>
              <button type="submit" disabled={inviting}>
                <Icon name="plus" size={15} />
                {inviting ? "Creating account…" : "Create account"}
              </button>
              <span className="field-help" style={{ margin: 0 }}>
                Creates a confirmed account immediately; public signup remains disabled.
              </span>
            </div>
          </form>
        </div>
      </details>

      {banner && (
        <p className={banner.ok ? "notice notice-success" : "error"} role={banner.ok ? "status" : "alert"}>
          {banner.text}
        </p>
      )}

      <section className="card flush" aria-label="Team members">
        <div className="panel-title">
          <div>
            <h2>Workspace accounts</h2>
            <p>
              {members.length} total · {activeCount} active
            </p>
          </div>
          <div className="row">
            <input
              ref={searchRef}
              type="search"
              placeholder="Search email… (/)"
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setPage(0);
              }}
              style={{ width: 210, margin: 0, padding: "7px 10px", fontSize: 13.5 }}
            />
            <div className="segmented" role="group" aria-label="Filter by status">
              {(["all", "active", "inactive"] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  className={statusFilter === st ? "segmented-active" : "quiet"}
                  onClick={() => {
                    setStatusFilter(st);
                    setPage(0);
                  }}
                >
                  {st === "all" ? "All" : st === "active" ? "Active" : "Inactive"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="table-scroll table-contained">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Role</th>
                <th>Outlook</th>
                <th>Status</th>
                <th>Added</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((m, idx) => {
                const isSelf = m.user_id === currentUserId;
                const rowBusy = busyId === m.user_id && isPending;
                const rowClasses = [!m.is_active ? "row-disabled" : "", activeRowIndex === idx ? "row-active" : ""]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <tr
                    key={m.user_id}
                    ref={el => {
                      rowRefs.current[idx] = el;
                    }}
                    className={rowClasses || undefined}
                    onMouseEnter={() => setActiveRowIndex(idx)}
                  >
                    <td>
                      <div className="who-cell">
                        <span className="avatar" style={{ width: 30, height: 30, fontSize: 12 }}>
                          {initialsOf(m.email)}
                        </span>
                        <div>
                          <strong>{m.email}</strong>
                          {isSelf && (
                            <>
                              {" "}
                              <span className="tag tag-brand">You</span>
                            </>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      {isSelf ? (
                        <span className="tag tag-brand">Admin</span>
                      ) : (
                        <SelectMenu<TeamRole>
                          ariaLabel={`Role for ${m.email}`}
                          value={m.role}
                          disabled={rowBusy}
                          compact
                          onChange={next => handleRoleChange(m, next)}
                          options={[
                            { value: "member", label: "Member" },
                            { value: "admin", label: "Admin" },
                          ]}
                        />
                      )}
                    </td>
                    <td>
                      <span className="row" style={{ gap: 7 }}>
                        <span className={`status-dot ${m.outlook_active ? "is-ok" : "is-off"}`} />
                        <span className="muted" style={{ fontSize: 13 }}>
                          {m.outlook_active ? m.outlook_email || "Connected" : "Not connected"}
                        </span>
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${m.is_active ? "badge-active" : "badge-inactive"}`}>
                        {m.is_active ? "Active" : "Deactivated"}
                      </span>
                    </td>
                    <td className="contact-date">
                      {new Date(m.created_at).toLocaleDateString(undefined, {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </td>
                    <td className="num">
                      <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                        <button
                          type="button"
                          className="secondary small"
                          disabled={rowBusy}
                          onClick={() => {
                            setResetTarget(m);
                            setResetPwd(generateStrongPassword(16));
                            setResetError(null);
                          }}
                        >
                          Reset password
                        </button>
                        <button
                          type="button"
                          className="quiet small"
                          disabled={rowBusy}
                          title="Send Supabase self-service reset email"
                          onClick={() => handleSendResetLink(m)}
                        >
                          Email link
                        </button>
                        {!isSelf && (
                          <button
                            type="button"
                            className={m.is_active ? "danger small" : "secondary small"}
                            disabled={rowBusy}
                            onClick={() => handleToggleActive(m, !m.is_active)}
                          >
                            {m.is_active ? "Deactivate" : "Reactivate"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty-state" style={{ padding: "28px 16px" }}>
                    No accounts match your filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="pagination">
          <span>
            Showing {filtered.length} accounts · Page {safePage + 1} of {totalPages}
          </span>
          <div className="pagination-controls">
            <div className="page-size-picker">
              <span>Rows</span>
              <SelectMenu
                ariaLabel="Team accounts per page"
                compact
                align="right"
                value={String(pageSize)}
                onChange={changePageSize}
                options={TABLE_PAGE_SIZES.map(n => ({ value: String(n), label: String(n) }))}
              />
            </div>
            {totalPages > 1 && (
              <nav className="pagination-pages" aria-label="Team pages">
                <button type="button" className="secondary" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                  Previous
                </button>
                {pages.map((entry, idx) =>
                  entry === "ellipsis" ? (
                    <span key={`e-${idx}`} className="page-ellipsis" aria-hidden="true">
                      …
                    </span>
                  ) : (
                    <button
                      key={entry}
                      type="button"
                      className={entry === safePage ? "page-current" : "secondary"}
                      aria-current={entry === safePage ? "page" : undefined}
                      onClick={() => setPage(entry)}
                    >
                      {entry + 1}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  className="secondary"
                  disabled={safePage + 1 >= totalPages}
                  onClick={() => setPage(safePage + 1)}
                >
                  Next
                </button>
              </nav>
            )}
          </div>
        </div>
      </section>

      {resetTarget && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Reset password for ${resetTarget.email}`}
          onClick={e => {
            if (e.target === e.currentTarget) setResetTarget(null);
          }}
        >
          <div className="card" style={{ width: "min(480px, 100%)", margin: "auto", boxShadow: "var(--shadow-pop)" }}>
            <div className="card-head">
              <div>
                <h2>Reset password</h2>
                <p>{resetTarget.email}</p>
              </div>
              <button type="button" className="quiet small" onClick={() => setResetTarget(null)}>
                <Icon name="close" size={16} />
              </button>
            </div>
            <form onSubmit={handleResetSubmit}>
              <label>
                New temporary password
                <div className="pwd-field">
                  <input
                    type="text"
                    required
                    minLength={12}
                    maxLength={128}
                    autoComplete="off"
                    value={resetPwd}
                    onChange={e => setResetPwd(e.target.value)}
                    className="code-input"
                  />
                  <button
                    type="button"
                    className="secondary small"
                    onClick={() => setResetPwd(generateStrongPassword(16))}
                  >
                    Generate
                  </button>
                  <button
                    type="button"
                    className="secondary small"
                    onClick={() =>
                      void copy(resetPwd, () => {
                        setCopiedReset(true);
                        setTimeout(() => setCopiedReset(false), 1800);
                      })
                    }
                  >
                    {copiedReset ? "Copied" : "Copy"}
                  </button>
                </div>
              </label>
              {resetError && (
                <p className="error" role="alert">
                  {resetError}
                </p>
              )}
              <div className="row" style={{ marginTop: 14 }}>
                <button type="submit" disabled={isPending || resetPwd.length < 12}>
                  {isPending ? "Saving…" : "Update password"}
                </button>
                <button type="button" className="secondary" disabled={isPending} onClick={() => setResetTarget(null)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
