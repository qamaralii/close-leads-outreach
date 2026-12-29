"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { pageRange, TABLE_PAGE_SIZES, type TablePageSize } from "@/lib/contact-directory";
import { hasOpenDialog, isTypingTarget, readStoredPageSize, writeStoredPageSize } from "@/lib/keyboard";
import { duplicateCampaign } from "./actions";
import { DeleteDraftButton, DuplicateCampaignButton } from "./campaign-actions";
import { SelectMenu } from "./select-menu";

export type CampaignStatusFilter = "all" | "draft" | "scheduled" | "submitted";
export type CampaignFormatFilter = "all" | "html" | "plain";
export type CampaignSortOption = "newest" | "oldest" | "recipients" | "subject";

export type CampaignListRow = {
  id: string;
  status: string;
  is_html: boolean;
  subject_template: string;
  expected_recipient_count: number;
  created_at: string;
  scheduled_at: string | null;
  timezone: string | null;
  scheduled_label: string | null;
};

const STORAGE_KEY = "outreach:pageSize:campaigns";

function buildHref(state: {
  page: number;
  limit: TablePageSize;
  q: string;
  status: CampaignStatusFilter;
  format: CampaignFormatFilter;
  sort: CampaignSortOption;
}) {
  const params = new URLSearchParams();
  if (state.page > 1) params.set("page", String(state.page));
  if (state.limit !== 6) params.set("limit", String(state.limit));
  if (state.q.trim()) params.set("q", state.q.trim());
  if (state.status !== "all") params.set("status", state.status);
  if (state.format !== "all") params.set("format", state.format);
  if (state.sort !== "newest") params.set("sort", state.sort);
  const qs = params.toString();
  return qs ? `/?${qs}` : "/";
}

export function CampaignsTable({
  campaigns,
  pageNum,
  pageSize,
  hasExplicitLimit,
  totalCampaigns,
  initialSearch,
  statusFilter,
  formatFilter,
  sortOption,
}: {
  campaigns: CampaignListRow[];
  pageNum: number;
  pageSize: TablePageSize;
  hasExplicitLimit: boolean;
  totalCampaigns: number;
  initialSearch: string;
  statusFilter: CampaignStatusFilter;
  formatFilter: CampaignFormatFilter;
  sortOption: CampaignSortOption;
}) {
  const router = useRouter();
  const [search, setSearch] = useState(initialSearch);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [dupBusy, setDupBusy] = useState(false);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const totalPages = Math.max(1, Math.ceil(totalCampaigns / pageSize));
  const pageIndex = pageNum - 1;
  const pages = pageRange(pageIndex, totalPages);
  const hasFilters = Boolean(initialSearch.trim() || statusFilter !== "all" || formatFilter !== "all");

  useEffect(() => {
    setSearch(initialSearch);
  }, [initialSearch]);

  // Debounce subject search into URL query params.
  useEffect(() => {
    if (search.trim() === initialSearch.trim()) return;
    const timer = setTimeout(() => {
      router.replace(
        buildHref({
          page: 1,
          limit: pageSize,
          q: search,
          status: statusFilter,
          format: formatFilter,
          sort: sortOption,
        }),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [search, initialSearch, pageSize, statusFilter, formatFilter, sortOption, router]);

  // Restore saved row-count preference when visiting `/` without an explicit ?limit=.
  useEffect(() => {
    if (hasExplicitLimit) {
      writeStoredPageSize(STORAGE_KEY, pageSize);
      return;
    }
    const stored = readStoredPageSize(STORAGE_KEY, TABLE_PAGE_SIZES, 6);
    if (stored !== pageSize) {
      router.replace(
        buildHref({
          page: 1,
          limit: stored,
          q: initialSearch,
          status: statusFilter,
          format: formatFilter,
          sort: sortOption,
        }),
      );
    }
  }, [hasExplicitLimit, pageSize, initialSearch, statusFilter, formatFilter, sortOption, router]);

  useEffect(() => {
    setActiveIndex(-1);
  }, [pageNum, pageSize, initialSearch, statusFilter, formatFilter, sortOption]);

  useEffect(() => {
    if (activeIndex >= 0) {
      rowRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex]);

  const navigate = (overrides: Partial<{
    page: number;
    limit: TablePageSize;
    q: string;
    status: CampaignStatusFilter;
    format: CampaignFormatFilter;
    sort: CampaignSortOption;
  }>) => {
    router.push(
      buildHref({
        page: overrides.page ?? pageNum,
        limit: overrides.limit ?? pageSize,
        q: overrides.q ?? search,
        status: overrides.status ?? statusFilter,
        format: overrides.format ?? formatFilter,
        sort: overrides.sort ?? sortOption,
      }),
    );
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey) return;
      if (event.key === "Escape" && isTypingTarget(event.target)) {
        (event.target as HTMLElement).blur();
        return;
      }

      // Alt/Option + D duplicates focused campaign without conflicting with browser bookmark shortcut.
      if (event.altKey && !event.shiftKey && event.code === "KeyD") {
        if (!hasOpenDialog() && activeIndex >= 0 && campaigns[activeIndex] && !dupBusy) {
          event.preventDefault();
          const row = campaigns[activeIndex];
          setDupBusy(true);
          duplicateCampaign(row.id)
            .then(res => {
              if (res.campaignId) router.push(`/campaigns/${res.campaignId}/edit`);
            })
            .finally(() => setDupBusy(false));
        }
        return;
      }

      if (event.altKey) return;
      if (isTypingTarget(event.target) || hasOpenDialog()) return;

      const key = event.key;
      if (key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
      } else if ((key === "ArrowDown" || key === "j") && campaigns.length > 0) {
        event.preventDefault();
        setActiveIndex(prev => (prev < 0 ? 0 : Math.min(campaigns.length - 1, prev + 1)));
      } else if ((key === "ArrowUp" || key === "k") && campaigns.length > 0) {
        event.preventDefault();
        setActiveIndex(prev => (prev <= 0 ? 0 : prev - 1));
      } else if (key === "ArrowRight" && pageNum < totalPages) {
        event.preventDefault();
        navigate({ page: pageNum + 1 });
      } else if (key === "ArrowLeft" && pageNum > 1) {
        event.preventDefault();
        navigate({ page: pageNum - 1 });
      } else if (key === "Enter" && activeIndex >= 0 && campaigns[activeIndex]) {
        event.preventDefault();
        const row = campaigns[activeIndex];
        router.push(
          row.status === "draft" && row.expected_recipient_count === 0
            ? `/campaigns/${row.id}/edit`
            : `/campaigns/${row.id}`,
        );
      } else if (event.code === "KeyD" && activeIndex >= 0 && campaigns[activeIndex] && !dupBusy) {
        event.preventDefault();
        const row = campaigns[activeIndex];
        setDupBusy(true);
        duplicateCampaign(row.id)
          .then(res => {
            if (res.campaignId) router.push(`/campaigns/${res.campaignId}/edit`);
          })
          .finally(() => setDupBusy(false));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, campaigns, dupBusy, pageNum, pageSize, search, statusFilter, formatFilter, sortOption, totalPages]);

  function changePageSize(nextRaw: string) {
    const next = Number(nextRaw) as TablePageSize;
    writeStoredPageSize(STORAGE_KEY, next);
    navigate({ page: 1, limit: next });
  }

  return (
    <>
      <div className="contact-toolbar">
        <label className="search-field">
          Search campaigns
          <input
            ref={searchRef}
            type="search"
            placeholder="Filter by subject… (/)"
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </label>

        <div className="quick-filters" aria-label="Filter campaigns by status">
          <div className="segmented" role="group" aria-label="Campaign status">
            {(["all", "draft", "scheduled", "submitted"] as const).map(st => (
              <button
                key={st}
                type="button"
                className={statusFilter === st ? "segmented-active" : "quiet"}
                onClick={() => navigate({ page: 1, status: st })}
              >
                {st === "all" ? "All" : st[0].toUpperCase() + st.slice(1)}
              </button>
            ))}
          </div>
        </div>

        <div className="order-field" style={{ flex: "0 0 132px" }}>
          <span className="filter-field-label">Format</span>
          <SelectMenu<CampaignFormatFilter>
            ariaLabel="Campaign format"
            value={formatFilter}
            active={formatFilter !== "all"}
            onChange={next => navigate({ page: 1, format: next })}
            options={[
              { value: "all", label: "All formats" },
              { value: "html", label: "HTML" },
              { value: "plain", label: "Plain text" },
            ]}
          />
        </div>

        <div className="sort-field">
          <span className="filter-field-label">Sort by</span>
          <SelectMenu<CampaignSortOption>
            ariaLabel="Sort campaigns"
            align="right"
            value={sortOption}
            onChange={next => navigate({ page: 1, sort: next })}
            options={[
              { value: "newest", label: "Newest first" },
              { value: "oldest", label: "Oldest first" },
              { value: "recipients", label: "Most recipients" },
              { value: "subject", label: "Subject A–Z" },
            ]}
          />
        </div>

        {hasFilters && (
          <button
            type="button"
            className="quiet small"
            onClick={() => {
              setSearch("");
              navigate({ page: 1, q: "", status: "all", format: "all" });
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {campaigns.length === 0 ? (
        <div className="empty-state">
          <h2>No matching campaigns</h2>
          <p>Try clearing or adjusting your search, status, or format filter.</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setSearch("");
              navigate({ page: 1, q: "", status: "all", format: "all" });
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="table-scroll table-contained" tabIndex={0} role="region" aria-label="Recent campaigns">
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
              {campaigns.map((c, idx) => {
                const targetHref =
                  c.status === "draft" && c.expected_recipient_count === 0
                    ? `/campaigns/${c.id}/edit`
                    : `/campaigns/${c.id}`;
                return (
                  <tr
                    key={c.id}
                    ref={el => {
                      rowRefs.current[idx] = el;
                    }}
                    className={`clickable${activeIndex === idx ? " row-active" : ""}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                  >
                    <td className="campaign-subject">
                      <Link href={targetHref}>{c.subject_template}</Link>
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
                      {c.scheduled_label && c.timezone ? (
                        <>
                          <span>{c.scheduled_label}</span>
                          <small className="contact-email">{c.timezone.replaceAll("_", " ")}</small>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td className="num">
                      <div className="row-actions">
                        <DuplicateCampaignButton campaignId={c.id} compact />
                        {c.status === "draft" && (
                          <DeleteDraftButton campaignId={c.id} subject={c.subject_template} compact />
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="pagination">
        <span>
          Page {pageNum} of {totalPages} · Submitted means accepted by Microsoft Graph
        </span>
        <div className="pagination-controls">
          <div className="page-size-picker">
            <span>Rows</span>
            <SelectMenu
              ariaLabel="Campaign rows per page"
              compact
              align="right"
              value={String(pageSize)}
              onChange={changePageSize}
              options={TABLE_PAGE_SIZES.map(n => ({ value: String(n), label: String(n) }))}
            />
          </div>
          {totalPages > 1 && (
            <nav className="pagination-pages" aria-label="Campaign pages">
              {pageNum > 1 ? (
                <Link
                  className="button secondary"
                  href={buildHref({
                    page: pageNum - 1,
                    limit: pageSize,
                    q: initialSearch,
                    status: statusFilter,
                    format: formatFilter,
                    sort: sortOption,
                  })}
                >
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
                    href={buildHref({
                      page: entry + 1,
                      limit: pageSize,
                      q: initialSearch,
                      status: statusFilter,
                      format: formatFilter,
                      sort: sortOption,
                    })}
                    aria-label={`Page ${entry + 1}`}
                  >
                    {entry + 1}
                  </Link>
                ),
              )}
              {pageNum < totalPages ? (
                <Link
                  className="button secondary"
                  href={buildHref({
                    page: pageNum + 1,
                    limit: pageSize,
                    q: initialSearch,
                    status: statusFilter,
                    format: formatFilter,
                    sort: sortOption,
                  })}
                >
                  Next
                </Link>
              ) : (
                <span className="button secondary disabled" aria-disabled="true">
                  Next
                </span>
              )}
            </nav>
          )}
        </div>
      </div>
    </>
  );
}
