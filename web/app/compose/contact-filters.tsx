"use client";

import { useEffect, useRef, useState } from "react";
import {
  countActiveFilters,
  EMPTY_CONTACT_FILTERS,
  EMPTY_DIRECTORY_FACETS,
  type ContactFilters,
  type ContactSort,
  type DirectoryFacets,
  type SortDirection,
} from "@/lib/contact-directory";
import { Icon } from "../icons";
import { SelectMenu } from "../select-menu";

type MultiKey =
  | "leadStatus"
  | "opportunityStage"
  | "opportunityStatus"
  | "owner"
  | "referralSource"
  | "jobFunction"
  | "seniorityLevel"
  | "industry"
  | "country";

function MultiSelectPopover({
  label,
  options,
  selected,
  onChange,
  compact = false,
  formatOption,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  compact?: boolean;
  formatOption?: (value: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function toggle(value: string) {
    if (selected.includes(value)) onChange(selected.filter(v => v !== value));
    else onChange([...selected, value]);
  }

  const displayValue = (value: string) => (formatOption ? formatOption(value) : value);
  const summaryText =
    selected.length === 0
      ? compact
        ? label
        : `Any ${label.toLowerCase()}`
      : selected.length === 1
        ? compact
          ? `${label}: ${displayValue(selected[0])}`
          : displayValue(selected[0])
        : compact
          ? `${label} (${selected.length})`
          : `${selected.length} selected`;

  return (
    <div className={`multi-filter${open ? " open" : ""}`} ref={rootRef}>
      <button
        type="button"
        className={`multi-filter-trigger${selected.length > 0 ? " active" : ""}${compact ? " compact" : ""}`}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={options.length === 0 && selected.length === 0}
        onClick={() => setOpen(v => !v)}
      >
        <span className="multi-filter-label">{summaryText}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className="multi-filter-menu" role="listbox" aria-multiselectable="true" aria-label={label}>
          {options.length === 0 ? (
            <div className="multi-filter-empty">No values synced yet</div>
          ) : (
            <div className="multi-filter-options">
              {options.map(option => {
                const checked = selected.includes(option);
                return (
                  <label key={option} className={`multi-filter-option${checked ? " checked" : ""}`}>
                    <input type="checkbox" checked={checked} onChange={() => toggle(option)} />
                    <span>{displayValue(option)}</span>
                  </label>
                );
              })}
            </div>
          )}
          {selected.length > 0 && (
            <div className="multi-filter-footer">
              <button type="button" className="quiet small" onClick={() => onChange([])}>
                Clear {label.toLowerCase()}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function formatOppStatus(value: string) {
  if (!value) return value;
  return value[0].toUpperCase() + value.slice(1);
}

export function ContactFilterBar({
  filters,
  facets,
  sort,
  direction,
  onChangeFilters,
  onChangeSort,
  onChangeDirection,
  onClearAll,
  searchInputRef,
  expanded: controlledExpanded,
  onExpandedChange,
}: {
  filters: ContactFilters;
  facets: DirectoryFacets | null;
  sort: ContactSort;
  direction: SortDirection;
  onChangeFilters: (next: ContactFilters) => void;
  onChangeSort: (next: ContactSort) => void;
  onChangeDirection: (next: SortDirection) => void;
  onClearAll: () => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
  expanded?: boolean;
  onExpandedChange?: (next: boolean) => void;
}) {
  const [internalExpanded, setInternalExpanded] = useState(false);
  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(expanded) : next;
    if (onExpandedChange) onExpandedChange(resolved);
    else setInternalExpanded(resolved);
  };
  const f = facets ?? EMPTY_DIRECTORY_FACETS;

  const setMulti = (key: MultiKey, values: string[]) => {
    onChangeFilters({ ...filters, [key]: values });
  };

  const removeMultiValue = (key: MultiKey, value: string) => {
    onChangeFilters({ ...filters, [key]: filters[key].filter(item => item !== value) });
  };

  const advancedCount =
    filters.opportunityStatus.length +
    (filters.hasOpportunity !== "any" ? 1 : 0) +
    filters.referralSource.length +
    filters.jobFunction.length +
    filters.seniorityLevel.length +
    filters.industry.length +
    filters.country.length +
    (filters.title.trim() ? 1 : 0) +
    (filters.primaryOnly ? 1 : 0) +
    (filters.hasPhone ? 1 : 0) +
    (filters.hideUnsubscribed ? 1 : 0);

  const totalActive = countActiveFilters(filters, false);

  const activeChips: { id: string; label: string; onRemove: () => void }[] = [];
  for (const v of filters.leadStatus) activeChips.push({ id: `status:${v}`, label: `Status: ${v}`, onRemove: () => removeMultiValue("leadStatus", v) });
  for (const v of filters.opportunityStage) activeChips.push({ id: `stage:${v}`, label: `Stage: ${v}`, onRemove: () => removeMultiValue("opportunityStage", v) });
  for (const v of filters.opportunityStatus) activeChips.push({ id: `opptype:${v}`, label: `Opp: ${formatOppStatus(v)}`, onRemove: () => removeMultiValue("opportunityStatus", v) });
  if (filters.hasOpportunity !== "any") {
    activeChips.push({
      id: "hasOpp",
      label: filters.hasOpportunity === "yes" ? "Has opportunity" : "No opportunity",
      onRemove: () => onChangeFilters({ ...filters, hasOpportunity: "any" }),
    });
  }
  for (const v of filters.owner) activeChips.push({ id: `owner:${v}`, label: `Owner: ${v}`, onRemove: () => removeMultiValue("owner", v) });
  for (const v of filters.referralSource) activeChips.push({ id: `ref:${v}`, label: `Referral: ${v}`, onRemove: () => removeMultiValue("referralSource", v) });
  for (const v of filters.jobFunction) activeChips.push({ id: `jf:${v}`, label: `Function: ${v}`, onRemove: () => removeMultiValue("jobFunction", v) });
  for (const v of filters.seniorityLevel) activeChips.push({ id: `sen:${v}`, label: `Seniority: ${v}`, onRemove: () => removeMultiValue("seniorityLevel", v) });
  for (const v of filters.industry) activeChips.push({ id: `ind:${v}`, label: `Industry: ${v}`, onRemove: () => removeMultiValue("industry", v) });
  for (const v of filters.country) activeChips.push({ id: `ctry:${v}`, label: `Country: ${v}`, onRemove: () => removeMultiValue("country", v) });
  if (filters.title.trim()) {
    activeChips.push({
      id: "title",
      label: `Title: "${filters.title.trim()}"`,
      onRemove: () => onChangeFilters({ ...filters, title: "" }),
    });
  }
  if (filters.hasEmail) activeChips.push({ id: "hasEmail", label: "Has email", onRemove: () => onChangeFilters({ ...filters, hasEmail: false }) });
  if (filters.primaryOnly) activeChips.push({ id: "primaryOnly", label: "Primary contact", onRemove: () => onChangeFilters({ ...filters, primaryOnly: false }) });
  if (filters.hasPhone) activeChips.push({ id: "hasPhone", label: "Has phone", onRemove: () => onChangeFilters({ ...filters, hasPhone: false }) });
  if (filters.hideUnsubscribed) {
    activeChips.push({
      id: "hideUnsub",
      label: "Hide unsubscribed",
      onRemove: () => onChangeFilters({ ...filters, hideUnsubscribed: false }),
    });
  }

  return (
    <div className="filter-shell">
      <div className="contact-toolbar">
        <label className="search-field">
          Search contacts
          <input
            ref={searchInputRef}
            type="search"
            placeholder="Search by name, company, email, or title (/)"
            value={filters.q}
            onChange={e => onChangeFilters({ ...filters, q: e.target.value })}
          />
        </label>

        <div className="quick-filters" aria-label="Quick filters">
          <MultiSelectPopover
            label="Status"
            options={f.lead_statuses}
            selected={filters.leadStatus}
            onChange={next => setMulti("leadStatus", next)}
            compact
          />
          <MultiSelectPopover
            label="Opp stage"
            options={f.opportunity_stages}
            selected={filters.opportunityStage}
            onChange={next => setMulti("opportunityStage", next)}
            compact
          />
          <MultiSelectPopover
            label="Owner"
            options={f.owners}
            selected={filters.owner}
            onChange={next => setMulti("owner", next)}
            compact
          />
          <button
            type="button"
            className={`filter-toggle${expanded || advancedCount > 0 ? " active" : ""}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
          >
            <Icon name="filter" size={14} />
            <span>More filters{advancedCount > 0 ? ` (${advancedCount})` : ""}</span>
          </button>
          <label className={`filter-toggle${filters.hasEmail ? " active" : ""}`}>
            <input
              type="checkbox"
              checked={filters.hasEmail}
              onChange={e => onChangeFilters({ ...filters, hasEmail: e.target.checked })}
            />
            <span>Has email</span>
          </label>
        </div>

        <div className="sort-field">
          <span className="filter-field-label">Sort by</span>
          <SelectMenu<ContactSort>
            ariaLabel="Sort by"
            value={sort}
            onChange={next => {
              onChangeSort(next);
              onChangeDirection(next === "created" ? "desc" : "asc");
            }}
            options={[
              { value: "name", label: "Name" },
              { value: "company", label: "Company" },
              { value: "created", label: "Created in Close" },
            ]}
          />
        </div>
        <div className="order-field">
          <span className="filter-field-label">Order</span>
          <SelectMenu<SortDirection>
            ariaLabel="Order"
            value={direction}
            align="right"
            onChange={onChangeDirection}
            options={[
              { value: "asc", label: sort === "created" ? "Oldest first" : "A–Z" },
              { value: "desc", label: sort === "created" ? "Newest first" : "Z–A" },
            ]}
          />
        </div>
      </div>

      {expanded && (
        <div className="filter-panel" aria-label="Additional Close filters">
          <div className="filter-group">
            <span className="filter-group-title">Lead custom fields</span>
            <div className="filter-group-grid">
              <div className="filter-field">
                <span className="filter-field-label">Referral Source</span>
                <MultiSelectPopover
                  label="Referral Source"
                  options={f.referral_sources}
                  selected={filters.referralSource}
                  onChange={next => setMulti("referralSource", next)}
                />
              </div>
              <div className="filter-field">
                <span className="filter-field-label">Job Function</span>
                <MultiSelectPopover
                  label="Job Function"
                  options={f.job_functions}
                  selected={filters.jobFunction}
                  onChange={next => setMulti("jobFunction", next)}
                />
              </div>
              <div className="filter-field">
                <span className="filter-field-label">Seniority Level</span>
                <MultiSelectPopover
                  label="Seniority Level"
                  options={f.seniority_levels}
                  selected={filters.seniorityLevel}
                  onChange={next => setMulti("seniorityLevel", next)}
                />
              </div>
              <div className="filter-field">
                <span className="filter-field-label">Industry</span>
                <MultiSelectPopover
                  label="Industry"
                  options={f.industries}
                  selected={filters.industry}
                  onChange={next => setMulti("industry", next)}
                />
              </div>
            </div>
          </div>

          <div className="filter-group">
            <span className="filter-group-title">Pipeline &amp; location</span>
            <div className="filter-group-grid">
              <div className="filter-field">
                <span className="filter-field-label">Opportunity status</span>
                <MultiSelectPopover
                  label="Opportunity status"
                  options={f.opportunity_status_types}
                  selected={filters.opportunityStatus}
                  onChange={next => setMulti("opportunityStatus", next)}
                  formatOption={formatOppStatus}
                />
              </div>
              <div className="filter-field">
                <span className="filter-field-label">Has opportunity</span>
                <SelectMenu<ContactFilters["hasOpportunity"]>
                  ariaLabel="Has opportunity"
                  value={filters.hasOpportunity}
                  active={filters.hasOpportunity !== "any"}
                  onChange={next =>
                    onChangeFilters({
                      ...filters,
                      hasOpportunity: next,
                    })
                  }
                  options={[
                    { value: "any", label: "Any" },
                    { value: "yes", label: "Has opportunity" },
                    { value: "no", label: "No opportunity" },
                  ]}
                />
              </div>
              <div className="filter-field">
                <span className="filter-field-label">Country</span>
                <MultiSelectPopover
                  label="Country"
                  options={f.countries}
                  selected={filters.country}
                  onChange={next => setMulti("country", next)}
                />
              </div>
              <label className="filter-field">
                <span className="filter-field-label">Contact title contains</span>
                <input
                  type="search"
                  placeholder="e.g. CTO, VP, Director"
                  value={filters.title}
                  onChange={e => onChangeFilters({ ...filters, title: e.target.value })}
                />
              </label>
            </div>
          </div>

          <div className="filter-flags-row">
            <label className={`filter-toggle small${filters.primaryOnly ? " active" : ""}`}>
              <input
                type="checkbox"
                checked={filters.primaryOnly}
                onChange={e => onChangeFilters({ ...filters, primaryOnly: e.target.checked })}
              />
              <span>Primary contact only</span>
            </label>
            <label className={`filter-toggle small${filters.hasPhone ? " active" : ""}`}>
              <input
                type="checkbox"
                checked={filters.hasPhone}
                onChange={e => onChangeFilters({ ...filters, hasPhone: e.target.checked })}
              />
              <span>Has phone</span>
            </label>
            <label className={`filter-toggle small${filters.hideUnsubscribed ? " active" : ""}`}>
              <input
                type="checkbox"
                checked={filters.hideUnsubscribed}
                onChange={e => onChangeFilters({ ...filters, hideUnsubscribed: e.target.checked })}
              />
              <span>Hide unsubscribed</span>
            </label>
            <div style={{ marginLeft: "auto" }}>
              <button
                type="button"
                className="quiet small"
                disabled={totalActive === 0 && !filters.q.trim()}
                onClick={() => onChangeFilters(EMPTY_CONTACT_FILTERS)}
              >
                Reset filters
              </button>
            </div>
          </div>
        </div>
      )}

      {activeChips.length > 0 && (
        <div className="active-filter-strip" aria-label="Active filters">
          {activeChips.map(chip => (
            <span className="filter-chip" key={chip.id}>
              <span>{chip.label}</span>
              <button
                type="button"
                className="quiet"
                aria-label={`Remove filter ${chip.label}`}
                onClick={chip.onRemove}
              >
                ×
              </button>
            </span>
          ))}
          <button type="button" className="quiet small" onClick={onClearAll}>
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}
