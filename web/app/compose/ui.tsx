"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { prepare, editCampaign } from "../actions";
import {
  CONTACT_PAGE_SIZE,
  countActiveFilters,
  EMPTY_CONTACT_FILTERS,
  MAX_BULK_SELECT,
  pageRange,
  serializeContactFilters,
  TABLE_PAGE_SIZES,
  type CampaignLineageSummary,
  type ContactFilters,
  type ContactRow,
  type ContactSort,
  type DirectoryFacets,
  type InitialDirectory,
  type SortDirection,
  type TablePageSize,
} from "@/lib/contact-directory";
import { hasOpenDialog, isTypingTarget, readStoredPageSize, writeStoredPageSize } from "@/lib/keyboard";
import { SelectMenu } from "../select-menu";
import type { SyncJob } from "@/lib/lead-sync";
import { DeliveryFields } from "../delivery-fields";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type Attachment, type Delivery } from "@/lib/delivery";
import { SyncControls } from "./sync-controls";
import { ContactFilterBar } from "./contact-filters";
import { ContactDetailDrawer } from "./contact-drawer";
import { PriorRecipientsDrawer } from "./prior-recipients-drawer";
import type { PriorRecipientRow } from "@/lib/prior-recipients";
import { HtmlPreview } from "../html-preview";
import { InlineMediaFields } from "../inline-media-fields";
import { Icon } from "../icons";
import {
  analyzeHtmlCompatibility,
  escapeHtml,
  extractBase64Images,
  MAX_HTML_BODY_LENGTH,
  MAX_HTML_IMPORT_BYTES,
  MAX_PLAIN_BODY_LENGTH,
} from "@/lib/html-email";
import { uploadAttachmentBlob } from "@/lib/upload-attachment";
import {
  inferFirstNameFromEmail,
  MERGE_VARIABLES,
  parseContactName,
  resolveFirstName,
  resolveFullName,
  resolveLastName,
  type MergeVariableKey,
} from "@/lib/preview";

type Contact = ContactRow;
export type DuplicateSource = {
  lineage: CampaignLineageSummary;
  subject: string;
  body: string;
  isHtml: boolean;
  cc: string[];
  attachmentIds: string[];
  inlineAttachmentIds: string[];
};

type Draft = {
  id: string;
  revision: number;
  requestId: string;
  leadIds: string[];
  allowUnsubscribedIds?: string[];
  sourceCampaignId?: string;
  excludePriorSent?: boolean;
  sourceLineage?: CampaignLineageSummary | null;
  subject: string;
  body: string;
  isHtml?: boolean;
  cc?: string[];
  attachmentIds?: string[];
  inlineAttachmentIds?: string[];
  savedContacts?: { contact_key?: string | null; close_lead_id: string; recipient_name: string | null; recipient_email: string }[];
};

function formatSelectedLabel(name: string | null | undefined, email: string | null | undefined, fallback: string) {
  const parsed = parseContactName({ contact_name: name ?? null, first_name: null, last_name: null, email: email ?? null });
  const cleanName = parsed.fullName || inferFirstNameFromEmail(email);
  const cleanEmail = email?.trim();
  if (cleanName && cleanEmail) return `${cleanName} (${cleanEmail})`;
  return cleanName || cleanEmail || fallback;
}

export function Composer({
  draft,
  duplicateSource,
  initialDirectory,
  initialSync,
}: {
  draft?: Draft;
  duplicateSource?: DuplicateSource;
  initialDirectory?: InitialDirectory;
  initialSync?: { job: SyncJob | null; lastSuccess: SyncJob | null };
}) {
  const router = useRouter();
  const lineage = duplicateSource?.lineage ?? draft?.sourceLineage ?? null;
  const priorEmailSet = useMemo(() => new Set(lineage?.prior_emails ?? []), [lineage]);
  const [priorFilterMode, setPriorFilterMode] = useState<"exclude" | "all" | "only">(
    duplicateSource ? "exclude" : draft?.excludePriorSent && lineage ? "exclude" : "all",
  );
  const excludePriorSent = Boolean(lineage && priorFilterMode === "exclude");
  const [step, setStep] = useState<"contacts" | "compose">(
    draft && draft.leadIds.length > 0 ? "compose" : "contacts",
  );
  const [contacts, setContacts] = useState<Contact[]>(initialDirectory?.contacts ?? []);
  const [selected, setSelected] = useState<string[]>(draft?.leadIds ?? []);
  const [allowUnsubscribedIds, setAllowUnsubscribedIds] = useState<string[]>(draft?.allowUnsubscribedIds ?? []);
  const [unsubConfirm, setUnsubConfirm] = useState<{
    key: string;
    name: string;
    email: string;
    label: string;
  } | null>(null);
  const [drawerContactKey, setDrawerContactKey] = useState<string | null>(null);
  const [priorDrawerOpen, setPriorDrawerOpen] = useState(false);
  const [selectedDetails, setSelectedDetails] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (draft?.savedContacts ?? []).flatMap(c => {
        const label = formatSelectedLabel(c.recipient_name, c.recipient_email, c.contact_key || c.close_lead_id);
        const entries: [string, string][] = [];
        if (c.contact_key) entries.push([c.contact_key, label]);
        entries.push([c.close_lead_id, label]);
        return entries;
      }),
    ),
  );
  const [selectedEmails, setSelectedEmails] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (draft?.savedContacts ?? []).flatMap(c => {
        const norm = c.recipient_email?.trim().toLowerCase();
        if (!norm) return [];
        const entries: [string, string][] = [];
        if (c.contact_key) entries.push([c.contact_key, norm]);
        entries.push([c.close_lead_id, norm]);
        return entries;
      }),
    ),
  );
  const [filters, setFilters] = useState<ContactFilters>(EMPTY_CONTACT_FILTERS);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<TablePageSize>(CONTACT_PAGE_SIZE);
  const [activeRowIndex, setActiveRowIndex] = useState(-1);
  const lastClickedIndexRef = useRef<number | null>(null);
  const contactRowRefs = useRef<(HTMLTableRowElement | null)[]>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [count, setCount] = useState(initialDirectory?.count ?? 0);
  const [summary, setSummary] = useState(initialDirectory?.summary ?? null);
  const [facets, setFacets] = useState<DirectoryFacets | null>(initialDirectory?.facets ?? null);
  const [pageJump, setPageJump] = useState("1");
  const [sort, setSort] = useState<ContactSort>("name");
  const [direction, setDirection] = useState<SortDirection>("asc");
  const [loading, setLoading] = useState(!initialDirectory);
  const [bulkPending, setBulkPending] = useState(false);
  const [bulkNotice, setBulkNotice] = useState("");
  const [contactError, setContactError] = useState("");
  const [retry, setRetry] = useState(0);
  const skipInitialFetch = useRef(Boolean(initialDirectory));
  const lastTextInputs = useRef({ q: "", title: "" });
  const syncCompleted = useCallback(() => setRetry(value => value + 1), []);

  const [subject, setSubject] = useState(draft?.subject ?? duplicateSource?.subject ?? "Hello {{company}}");
  const [body, setBody] = useState(draft?.body ?? duplicateSource?.body ?? "Hi {{first_name}},\n\n");
  const [isHtml, setIsHtml] = useState(Boolean(draft?.isHtml ?? duplicateSource?.isHtml));
  const [htmlPane, setHtmlPane] = useState<"split" | "code" | "preview">("split");
  const [inlineAttachmentIds, setInlineAttachmentIds] = useState<string[]>(
    draft?.inlineAttachmentIds ?? duplicateSource?.inlineAttachmentIds ?? [],
  );
  const [inlineFiles, setInlineFiles] = useState<Attachment[]>([]);
  const [inlineBusy, setInlineBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [importError, setImportError] = useState("");
  const [delivery, setDelivery] = useState<Delivery>({
    cc: draft?.cc ?? duplicateSource?.cc ?? [],
    attachmentIds: draft?.attachmentIds ?? duplicateSource?.attachmentIds ?? [],
  });
  const [deliveryBusy, setDeliveryBusy] = useState(false);
  const [requestId, setRequestId] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeFieldRef = useRef<"subject" | "body">("body");
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRequestId(crypto.randomUUID());
    const stored = readStoredPageSize("outreach:pageSize:contacts", TABLE_PAGE_SIZES, CONTACT_PAGE_SIZE);
    if (stored !== CONTACT_PAGE_SIZE) {
      skipInitialFetch.current = false;
      setPageSize(stored);
    }
  }, []);

  const filterKey = useMemo(() => serializeContactFilters(filters).toString(), [filters]);
  const hasAnyFilter = useMemo(() => countActiveFilters(filters, true) > 0, [filters]);

  const activeExcludeCampaign = lineage && priorFilterMode === "exclude" ? lineage.source_campaign_id : null;
  const activeOnlyCampaign = lineage && priorFilterMode === "only" ? lineage.source_campaign_id : null;

  useEffect(() => {
    if (skipInitialFetch.current) {
      skipInitialFetch.current = false;
      return;
    }
    const textChanged = lastTextInputs.current.q !== filters.q || lastTextInputs.current.title !== filters.title;
    lastTextInputs.current = { q: filters.q, title: filters.title };
    const controller = new AbortController();
    setLoading(true);
    setContactError("");
    const needSummary = !summary || retry > 0;
    const needFacets = !facets || retry > 0;
    const run = async () => {
      try {
        const params = serializeContactFilters(
          filters,
          new URLSearchParams({
            page: String(page),
            limit: String(pageSize),
            sort,
            direction,
            summary: needSummary ? "1" : "0",
            ...(needFacets ? { facets: "1" } : {}),
            ...(activeExcludeCampaign ? { excludeCampaign: activeExcludeCampaign } : {}),
            ...(activeOnlyCampaign ? { onlyCampaign: activeOnlyCampaign } : {}),
          }),
        );
        const response = await fetch(`/api/contacts?${params}`, { signal: controller.signal });
        if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) throw Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setContacts(data.contacts);
          setCount(data.count);
          if (data.summary) setSummary(data.summary);
          if (data.facets) setFacets(data.facets);
          const maxPage = Math.max(0, Math.ceil(data.count / pageSize) - 1);
          if (page > maxPage) setPage(maxPage);
          setSelectedDetails(current => {
            const next = { ...current };
            for (const contact of data.contacts as Contact[]) {
              const key = contact.contact_key || contact.close_lead_id;
              if (Object.hasOwn(next, key)) next[key] = formatSelectedLabel(contact.contact_name, contact.email, key);
            }
            return next;
          });
          setSelectedEmails(current => {
            const next = { ...current };
            for (const contact of data.contacts as Contact[]) {
              const key = contact.contact_key || contact.close_lead_id;
              const norm = contact.email?.trim().toLowerCase();
              if (norm && Object.hasOwn(next, key)) next[key] = norm;
            }
            return next;
          });
        }
      } catch {
        if (!controller.signal.aborted) setContactError("Could not load contacts. Try again or sign in again.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    const timer = textChanged ? setTimeout(() => { void run(); }, 250) : null;
    if (!timer) void run();
    return () => {
      if (timer) clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, activeExcludeCampaign, activeOnlyCampaign, page, pageSize, sort, direction, retry]);

  useEffect(() => {
    setPageJump(String(page + 1));
    setActiveRowIndex(-1);
    lastClickedIndexRef.current = null;
  }, [page, pageSize, filterKey]);

  useEffect(() => {
    if (activeRowIndex >= 0) {
      contactRowRefs.current[activeRowIndex]?.scrollIntoView({ block: "nearest" });
    }
  }, [activeRowIndex]);

  const totalPages = Math.max(1, Math.ceil(count / pageSize));
  const pages = useMemo(() => pageRange(page, totalPages), [page, totalPages]);

  function changePageSize(nextRaw: string) {
    const next = Number(nextRaw) as TablePageSize;
    writeStoredPageSize("outreach:pageSize:contacts", next);
    setPageSize(next);
    setPage(0);
  }

  function goToPage(target: number) {
    setPage(Math.max(0, Math.min(totalPages - 1, target)));
  }

  function updateFilters(next: ContactFilters) {
    setFilters(next);
    setPage(0);
    setBulkNotice("");
  }

  function clearAllFilters() {
    setFilters(EMPTY_CONTACT_FILTERS);
    setPage(0);
    setBulkNotice("");
  }

  function edited() {
    setRequestId(crypto.randomUUID());
  }

  function changePriorFilterMode(nextMode: "exclude" | "all" | "only") {
    if (!lineage || nextMode === priorFilterMode) return;
    setPriorFilterMode(nextMode);
    setPage(0);
    setBulkNotice("");
    if (nextMode === "exclude" && priorEmailSet.size > 0) {
      const removedKeys = selected.filter(id => {
        const norm = selectedEmails[id];
        if (norm && priorEmailSet.has(norm)) return true;
        const match = contacts.find(c => (c.contact_key || c.close_lead_id) === id || c.close_lead_id === id);
        return Boolean(match?.email && priorEmailSet.has(match.email.trim().toLowerCase()));
      });
      if (removedKeys.length > 0) {
        const removedSet = new Set(removedKeys);
        setSelected(current => current.filter(id => !removedSet.has(id)));
        setAllowUnsubscribedIds(current => current.filter(id => !removedSet.has(id)));
        setSelectedDetails(current => {
          const next = { ...current };
          for (const key of removedKeys) delete next[key];
          return next;
        });
        setSelectedEmails(current => {
          const next = { ...current };
          for (const key of removedKeys) delete next[key];
          return next;
        });
        setBulkNotice(
          `Excluded ${removedKeys.length} previously sent ${removedKeys.length === 1 ? "contact" : "contacts"} from your current selection.`,
        );
      }
    }
    edited();
  }

  function togglePriorRecipientFromDrawer(recipient: PriorRecipientRow) {
    const key = recipient.contact_key || recipient.close_lead_id;
    const currentlyChecked = isRowSelected(key, recipient.close_lead_id, !recipient.contact_key);
    if (currentlyChecked) {
      deselectKey(key, recipient.close_lead_id, !recipient.contact_key);
      return;
    }
    if (selected.length >= MAX_BULK_SELECT) return;
    if (priorFilterMode === "exclude") {
      setPriorFilterMode("all");
      setPage(0);
    }
    const label = formatSelectedLabel(recipient.recipient_name, recipient.recipient_email, key);
    setSelected(current => (current.includes(key) ? current : [...current, key]));
    setSelectedDetails(current => ({ ...current, [key]: label }));
    setSelectedEmails(current => ({ ...current, [key]: recipient.normalized_email }));
    edited();
  }

  function isRowSelected(rowKey: string, closeLeadId?: string, isPrimary?: boolean) {
    return selected.includes(rowKey) || Boolean(isPrimary && closeLeadId && selected.includes(closeLeadId));
  }

  function deselectKey(rowKey: string, closeLeadId?: string, isPrimary?: boolean) {
    const legacy = Boolean(isPrimary && closeLeadId && selected.includes(closeLeadId));
    setSelected(current => current.filter(id => id !== rowKey && !(legacy && id === closeLeadId)));
    setAllowUnsubscribedIds(current => current.filter(id => id !== rowKey && !(legacy && id === closeLeadId)));
    setSelectedDetails(current => {
      const next = { ...current };
      delete next[rowKey];
      return next;
    });
    setSelectedEmails(current => {
      const next = { ...current };
      delete next[rowKey];
      return next;
    });
    edited();
  }

  function requestToggleContact(
    target: {
      contact_key: string;
      close_lead_id: string;
      contact_name: string | null;
      email: string | null;
      is_primary_contact?: boolean;
      is_unsubscribed?: boolean;
    },
    forceNext?: boolean,
  ) {
    const rowKey = target.contact_key || target.close_lead_id;
    const currentlyChecked = isRowSelected(rowKey, target.close_lead_id, target.is_primary_contact);
    const nextChecked = forceNext ?? !currentlyChecked;
    if (!nextChecked) {
      deselectKey(rowKey, target.close_lead_id, target.is_primary_contact);
      return;
    }
    if (!target.email || selected.length >= MAX_BULK_SELECT) return;
    const label = formatSelectedLabel(target.contact_name, target.email, rowKey);
    if (target.is_unsubscribed) {
      setUnsubConfirm({
        key: rowKey,
        name: target.contact_name?.trim() || inferFirstNameFromEmail(target.email) || "This contact",
        email: target.email,
        label,
      });
      return;
    }
    setSelected(current => (current.includes(rowKey) ? current : [...current, rowKey]));
    setSelectedDetails(current => ({ ...current, [rowKey]: label }));
    setSelectedEmails(current => ({ ...current, [rowKey]: target.email!.trim().toLowerCase() }));
    edited();
  }

  function confirmIncludeUnsubscribed() {
    if (!unsubConfirm) return;
    const { key, label, email } = unsubConfirm;
    setSelected(current => (current.includes(key) || current.length >= MAX_BULK_SELECT ? current : [...current, key]));
    setAllowUnsubscribedIds(current => (current.includes(key) ? current : [...current, key]));
    setSelectedDetails(current => ({ ...current, [key]: label }));
    setSelectedEmails(current => ({ ...current, [key]: email.trim().toLowerCase() }));
    setUnsubConfirm(null);
    edited();
  }

  function applyRangeToggle(fromIdx: number, toIdx: number, nextChecked: boolean) {
    const start = Math.max(0, Math.min(fromIdx, toIdx));
    const end = Math.min(contacts.length - 1, Math.max(fromIdx, toIdx));
    const slice = contacts.slice(start, end + 1).filter(c => Boolean(c.email) && !c.is_unsubscribed);
    if (!slice.length) return;
    if (nextChecked) {
      const existing = new Set(selected);
      const nextSelected = [...selected];
      const nextDetails = { ...selectedDetails };
      const nextEmails = { ...selectedEmails };
      let added = 0;
      for (const c of slice) {
        const key = c.contact_key || c.close_lead_id;
        if (existing.has(key) || (c.is_primary_contact && existing.has(c.close_lead_id))) continue;
        if (nextSelected.length >= MAX_BULK_SELECT) break;
        existing.add(key);
        nextSelected.push(key);
        nextDetails[key] = formatSelectedLabel(c.contact_name, c.email, key);
        if (c.email) nextEmails[key] = c.email.trim().toLowerCase();
        added += 1;
      }
      if (added > 0) {
        setSelected(nextSelected);
        setSelectedDetails(nextDetails);
        setSelectedEmails(nextEmails);
        edited();
      }
    } else {
      const toRemove = new Set<string>();
      for (const c of slice) {
        toRemove.add(c.contact_key || c.close_lead_id);
        if (c.is_primary_contact) toRemove.add(c.close_lead_id);
      }
      setSelected(current => current.filter(id => !toRemove.has(id)));
      setAllowUnsubscribedIds(current => current.filter(id => !toRemove.has(id)));
      setSelectedDetails(current => {
        const next = { ...current };
        for (const id of toRemove) delete next[id];
        return next;
      });
      setSelectedEmails(current => {
        const next = { ...current };
        for (const id of toRemove) delete next[id];
        return next;
      });
      edited();
    }
  }

  const eligibleOnPage = useMemo(
    () => contacts.filter(c => Boolean(c.email) && !c.is_unsubscribed),
    [contacts],
  );
  const selectedOnPageCount = useMemo(
    () => eligibleOnPage.filter(c => isRowSelected(c.contact_key || c.close_lead_id, c.close_lead_id, c.is_primary_contact)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [eligibleOnPage, selected],
  );
  const allOnPageSelected = eligibleOnPage.length > 0 && selectedOnPageCount === eligibleOnPage.length;

  function toggleCurrentPage(selectAll: boolean) {
    setBulkNotice("");
    if (selectAll) {
      const existing = new Set(selected);
      const nextSelected = [...selected];
      const nextDetails = { ...selectedDetails };
      const nextEmails = { ...selectedEmails };
      let added = 0;
      for (const c of eligibleOnPage) {
        const key = c.contact_key || c.close_lead_id;
        if (existing.has(key) || (c.is_primary_contact && existing.has(c.close_lead_id))) continue;
        if (nextSelected.length >= MAX_BULK_SELECT) break;
        existing.add(key);
        nextSelected.push(key);
        nextDetails[key] = formatSelectedLabel(c.contact_name, c.email, key);
        if (c.email) nextEmails[key] = c.email.trim().toLowerCase();
        added += 1;
      }
      if (added > 0) {
        setSelected(nextSelected);
        setSelectedDetails(nextDetails);
        setSelectedEmails(nextEmails);
        edited();
      }
    } else {
      const toRemove = new Set<string>();
      for (const c of eligibleOnPage) {
        toRemove.add(c.contact_key || c.close_lead_id);
        if (c.is_primary_contact) toRemove.add(c.close_lead_id);
      }
      setSelected(current => current.filter(id => !toRemove.has(id)));
      setAllowUnsubscribedIds(current => current.filter(id => !toRemove.has(id)));
      setSelectedDetails(current => {
        const next = { ...current };
        for (const id of toRemove) delete next[id];
        return next;
      });
      setSelectedEmails(current => {
        const next = { ...current };
        for (const id of toRemove) delete next[id];
        return next;
      });
      edited();
    }
  }

  async function selectAllMatching() {
    setBulkPending(true);
    setBulkNotice("");
    setContactError("");
    try {
      const params = serializeContactFilters(
        filters,
        new URLSearchParams({
          sort,
          direction,
          ...(activeExcludeCampaign ? { excludeCampaign: activeExcludeCampaign } : {}),
          ...(activeOnlyCampaign ? { onlyCampaign: activeOnlyCampaign } : {}),
        }),
      );
      const response = await fetch(`/api/contacts/select?${params}`, { cache: "no-store" });
      if (!response.ok) throw Error();
      const data = (await response.json()) as {
        contacts: { contact_key: string; close_lead_id: string; contact_name: string | null; email: string | null }[];
        totalEligible: number;
        truncated: boolean;
      };
      const existing = new Set(selected);
      const nextSelected = [...selected];
      const nextDetails = { ...selectedDetails };
      const nextEmails = { ...selectedEmails };
      let added = 0;
      let hitCap = false;
      for (const c of data.contacts) {
        const key = c.contact_key || c.close_lead_id;
        if (existing.has(key)) continue;
        if (nextSelected.length >= MAX_BULK_SELECT) {
          hitCap = true;
          break;
        }
        existing.add(key);
        nextSelected.push(key);
        nextDetails[key] = formatSelectedLabel(c.contact_name, c.email, key);
        if (c.email) nextEmails[key] = c.email.trim().toLowerCase();
        added += 1;
      }
      if (added > 0) {
        setSelected(nextSelected);
        setSelectedDetails(nextDetails);
        setSelectedEmails(nextEmails);
        edited();
      }
      if (data.totalEligible === 0) {
        setBulkNotice("No eligible emailable contacts match the current filters.");
      } else if (hitCap || data.truncated) {
        setBulkNotice(
          `Added ${added.toLocaleString()} contacts (reached the ${MAX_BULK_SELECT.toLocaleString()}-recipient campaign limit out of ${data.totalEligible.toLocaleString()} eligible matches).`,
        );
      } else if (added === 0) {
        setBulkNotice(`All ${data.totalEligible.toLocaleString()} eligible matching contacts are already selected.`);
      } else {
        const skipped = Math.max(0, count - data.totalEligible);
        setBulkNotice(
          `Added ${added.toLocaleString()} matching ${added === 1 ? "contact" : "contacts"}${skipped > 0 ? ` (${skipped.toLocaleString()} without email or unsubscribed skipped)` : ""}.`,
        );
      }
    } catch {
      setContactError("Could not select all matching contacts. Try again.");
    } finally {
      setBulkPending(false);
    }
  }

  function switchMode(nextHtml: boolean) {
    if (nextHtml === isHtml) return;
    setIsHtml(nextHtml);
    setHtmlPane("split");
    setImportError("");
    setImportStatus("");
    if (!nextHtml) setInlineAttachmentIds([]);
    edited();
  }

  function insertAtCursor(snippet: string) {
    if (htmlPane === "preview") setHtmlPane("split");
    const el = textareaRef.current;
    if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
      const start = el.selectionStart, end = el.selectionEnd;
      const next = body.slice(0, start) + snippet + body.slice(end);
      setBody(next);
      edited();
      requestAnimationFrame(() => {
        el.focus();
        const cursor = start + snippet.length;
        el.setSelectionRange(cursor, cursor);
      });
    } else {
      setBody(current => (current ? `${current}\n${snippet}` : snippet));
      edited();
    }
  }

  function insertVariable(key: MergeVariableKey) {
    const token = `{{${key}}}`;
    if (activeFieldRef.current === "subject") {
      const el = subjectInputRef.current;
      if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
        const start = el.selectionStart, end = el.selectionEnd;
        const next = subject.slice(0, start) + token + subject.slice(end);
        setSubject(next);
        edited();
        requestAnimationFrame(() => {
          el.focus();
          const cursor = start + token.length;
          el.setSelectionRange(cursor, cursor);
        });
      } else {
        setSubject(current => `${current}${current ? " " : ""}${token}`);
        edited();
      }
      return;
    }
    insertAtCursor(token);
  }

  async function importSourceFile(file: File | undefined) {
    if (!file) return;
    setImportError("");
    setImportStatus("");
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!["html", "htm", "svg"].includes(ext)) {
      setImportError("Import accepts .html, .htm, or .svg files.");
      return;
    }
    if (ext === "svg" && file.size > MAX_HTML_BODY_LENGTH) {
      setImportError(`Inline SVG exceeds ${MAX_HTML_BODY_LENGTH.toLocaleString()} characters. Upload large SVGs under Embedded visuals (CID) below.`);
      return;
    }
    if (file.size > MAX_HTML_IMPORT_BYTES) {
      setImportError("File exceeds the 25 MB import limit.");
      return;
    }
    setImporting(true);
    try {
      const text = await file.text();
      if (!text.trim()) {
        setImportError("Imported file is empty.");
        return;
      }
      if (ext === "svg") {
        insertAtCursor(text.trim());
        setImportStatus(`Inserted ${file.name} into the HTML editor.`);
        return;
      }
      const { html: extractedHtml, images } = extractBase64Images(
        text,
        () => crypto.randomUUID(),
        inlineFiles.map(f => f.name),
      );
      if (extractedHtml.length > MAX_HTML_BODY_LENGTH) {
        setImportError(`HTML markup still exceeds ${MAX_HTML_BODY_LENGTH.toLocaleString()} characters after extracting embedded images.`);
        return;
      }
      if (images.length > 0) {
        const existingInlineBytes = inlineFiles.reduce((sum, f) => sum + f.size_bytes, 0);
        const extractedBytes = images.reduce((sum, img) => sum + img.bytes.byteLength, 0);
        if (inlineAttachmentIds.length + delivery.attachmentIds.length + images.length > MAX_ATTACHMENTS) {
          setImportError(`Found ${images.length} embedded images, which exceeds the 20-file limit per email.`);
          return;
        }
        if (existingInlineBytes + extractedBytes > MAX_ATTACHMENT_BYTES) {
          setImportError("Extracted embedded images exceed the 25 MB combined limit per email.");
          return;
        }
        const uploadedIds: string[] = [];
        for (let i = 0; i < images.length; i++) {
          const img = images[i];
          setImportStatus(`Extracting embedded visuals (${i + 1} of ${images.length})…`);
          const uploaded = await uploadAttachmentBlob(img.id, img.name, img.contentType, img.bytes);
          uploadedIds.push(uploaded.id);
        }
        setInlineAttachmentIds(current => [...current, ...uploadedIds]);
        setBody(extractedHtml);
        edited();
        setImportStatus(
          `Imported ${file.name} and moved ${uploadedIds.length} embedded ${uploadedIds.length === 1 ? "image" : "images"} to inline visuals (CID) for Outlook & Gmail compatibility.`,
        );
      } else {
        setBody(extractedHtml);
        edited();
        setImportStatus(`Imported ${file.name}.`);
      }
    } catch (err) {
      setImportStatus("");
      setImportError(err instanceof Error ? err.message : "Could not import the selected file.");
    } finally {
      setImporting(false);
    }
  }

  const samplePreviewHtml = useMemo(() => {
    if (!isHtml) return "";
    const firstSelected = contacts.find(
      c => selected.includes(c.contact_key || c.close_lead_id) || selected.includes(c.close_lead_id),
    );
    const samples: Record<MergeVariableKey, string> = {
      first_name: (firstSelected && resolveFirstName(firstSelected)) || "Alex",
      last_name: (firstSelected && resolveLastName(firstSelected)) || "Morgan",
      full_name: (firstSelected && resolveFullName(firstSelected)) || "Alex Morgan",
      company: firstSelected?.company_name?.trim() || "Acme Corp",
      title: firstSelected?.contact_title?.trim() || "VP Engineering",
      industry: firstSelected?.industry?.trim() || "Software",
      referral_source: firstSelected?.referral_source?.trim() || "Stotio",
      city: firstSelected?.city?.trim() || "Austin",
      country: firstSelected?.country?.trim() || "US",
    };
    return body.replace(
      /(?<!\{)\{\{\s*(first_name|last_name|full_name|company|title|industry|referral_source|city|country)\s*\}\}(?!\})/g,
      (_, key: MergeVariableKey) => escapeHtml(samples[key]),
    );
  }, [isHtml, body, contacts, selected]);

  const htmlWarnings = useMemo(
    () => (isHtml ? analyzeHtmlCompatibility(body, inlineFiles) : []),
    [isHtml, body, inlineFiles],
  );

  const maxBodyLength = isHtml ? MAX_HTML_BODY_LENGTH : MAX_PLAIN_BODY_LENGTH;
  const switchingFormat = Boolean(draft && Boolean(draft.isHtml) !== isHtml);

  async function save() {
    setPending(true);
    setError("");
    try {
      const selectedSet = new Set(selected);
      const input = {
        requestId: draft?.requestId ?? requestId,
        leadIds: selected,
        allowUnsubscribedIds: allowUnsubscribedIds.filter(id => selectedSet.has(id)),
        ...(lineage ? { sourceCampaignId: lineage.source_campaign_id, excludePriorSent } : {}),
        subject,
        body,
        isHtml,
        cc: delivery.cc,
        attachmentIds: delivery.attachmentIds,
        inlineAttachmentIds: isHtml ? inlineAttachmentIds : [],
      };
      const result = draft
        ? await editCampaign({ campaignId: draft.id, revision: draft.revision, editId: requestId }, input)
        : await prepare(input);
      if (result.campaignId) router.push(`/campaigns/${result.campaignId}`);
      else setError(result.error ?? "Preview failed.");
    } catch {
      setError("Response lost. Retry unchanged input to reuse the same request ID.");
    } finally {
      setPending(false);
    }
  }

  const canSave =
    !pending &&
    !deliveryBusy &&
    !inlineBusy &&
    !importing &&
    selected.length > 0 &&
    Boolean(requestId) &&
    Boolean(subject.trim()) &&
    Boolean(body.trim());

  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Alt/Option + Enter or Cmd/Ctrl + Enter on Step 2 saves the preview/draft even while focused inside Subject or Body.
      if (step === "compose" && (event.altKey || event.metaKey || event.ctrlKey) && event.key === "Enter") {
        if (canSave && !hasOpenDialog()) {
          event.preventDefault();
          void saveRef.current();
        }
        return;
      }

      if (step !== "contacts") return;
      if (event.metaKey || event.ctrlKey) return;

      // Alt/Option + F toggles More filters and Alt/Option + I opens Close details drawer (works on Mac & Win/Linux).
      if (event.altKey && !event.shiftKey) {
        if (event.code === "KeyF" && !hasOpenDialog()) {
          event.preventDefault();
          setFiltersExpanded(v => !v);
        } else if (event.code === "KeyI" && !hasOpenDialog() && activeRowIndex >= 0 && contacts[activeRowIndex]) {
          event.preventDefault();
          setDrawerContactKey(contacts[activeRowIndex].contact_key);
        }
        return;
      }

      if (event.key === "Escape") {
        if (isTypingTarget(event.target)) {
          (event.target as HTMLElement).blur();
          return;
        }
        if (filtersExpanded && !hasOpenDialog()) {
          event.preventDefault();
          setFiltersExpanded(false);
        }
        return;
      }

      if (isTypingTarget(event.target) || hasOpenDialog()) return;

      const key = event.key;
      if (key === "/") {
        event.preventDefault();
        searchInputRef.current?.focus();
      } else if (event.code === "KeyF") {
        event.preventDefault();
        setFiltersExpanded(v => !v);
      } else if ((key === "ArrowDown" || key === "j") && contacts.length > 0) {
        event.preventDefault();
        const prevIdx = activeRowIndex;
        const nextIdx = prevIdx < 0 ? 0 : Math.min(contacts.length - 1, prevIdx + 1);
        setActiveRowIndex(nextIdx);
        if (event.shiftKey && prevIdx >= 0) {
          applyRangeToggle(prevIdx, nextIdx, true);
        }
      } else if ((key === "ArrowUp" || key === "k") && contacts.length > 0) {
        event.preventDefault();
        const prevIdx = activeRowIndex;
        const nextIdx = prevIdx <= 0 ? 0 : prevIdx - 1;
        setActiveRowIndex(nextIdx);
        if (event.shiftKey && prevIdx >= 0) {
          applyRangeToggle(prevIdx, nextIdx, true);
        }
      } else if (key === " " && activeRowIndex >= 0 && contacts[activeRowIndex]) {
        event.preventDefault();
        const row = contacts[activeRowIndex];
        const rowKey = row.contact_key || row.close_lead_id;
        const checked = isRowSelected(rowKey, row.close_lead_id, row.is_primary_contact);
        if (event.shiftKey && lastClickedIndexRef.current !== null) {
          applyRangeToggle(lastClickedIndexRef.current, activeRowIndex, !checked);
        } else {
          requestToggleContact(row, !checked);
        }
        lastClickedIndexRef.current = activeRowIndex;
      } else if ((key === "Enter" || event.code === "KeyI") && activeRowIndex >= 0 && contacts[activeRowIndex]) {
        event.preventDefault();
        setDrawerContactKey(contacts[activeRowIndex].contact_key);
      } else if (key === "ArrowRight" && !loading && page + 1 < totalPages) {
        event.preventDefault();
        goToPage(page + 1);
      } else if (key === "ArrowLeft" && !loading && page > 0) {
        event.preventDefault();
        goToPage(page - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, canSave, contacts, activeRowIndex, filtersExpanded, loading, page, totalPages, selected, selectedDetails, selectedEmails]);

  const deliveryBadgeText = [
    delivery.cc.length ? `${delivery.cc.length} CC` : null,
    delivery.attachmentIds.length ? `${delivery.attachmentIds.length} ${delivery.attachmentIds.length === 1 ? "file" : "files"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div>
      {/* 2-Step Workspace Stepper */}
      <div className="stepper" role="tablist" aria-label="Campaign steps">
        <button
          type="button"
          role="tab"
          aria-selected={step === "contacts"}
          className={`step-tab${step === "contacts" ? " active" : selected.length > 0 ? " done" : ""}`}
          onClick={() => setStep("contacts")}
        >
          <span className="step-num">{selected.length > 0 && step !== "contacts" ? "✓" : "1"}</span>
          <span>Select contacts</span>
          <span className={`tag${selected.length > 0 ? " tag-brand" : ""}`}>{selected.length} selected</span>
        </button>
        <span className="step-divider" aria-hidden="true">→</span>
        <button
          type="button"
          role="tab"
          aria-selected={step === "compose"}
          className={`step-tab${step === "compose" ? " active" : ""}`}
          onClick={() => setStep("compose")}
        >
          <span className="step-num">2</span>
          <span>Compose &amp; preview</span>
          <span className="tag">{isHtml ? "HTML" : "Plain text"}</span>
        </button>
        <div className="step-meta">
          {step === "contacts" ? (
            <button
              type="button"
              className="small"
              disabled={pending || !selected.length}
              onClick={() => setStep("compose")}
            >
              Continue to compose
              <Icon name="arrowRight" size={15} />
            </button>
          ) : (
            <button type="button" className="secondary small" onClick={() => setStep("contacts")}>
              <Icon name="users" size={14} />
              Edit contacts ({selected.length})
            </button>
          )}
        </div>
      </div>

      {/* STEP 1: Full-Width Contact Directory */}
      {step === "contacts" && (
        <>
          {lineage && (
            <div className={`duplicate-banner${excludePriorSent ? " is-excluding" : ""}`} role="region" aria-label="Duplicated campaign tracking">
              <div className="duplicate-banner-info">
                <div className="row" style={{ gap: 8 }}>
                  <span className="tag tag-brand">
                    <Icon name="copy" size={12} />
                    Wave {lineage.chain_depth + 1}
                  </span>
                  <strong>Duplicated from “{lineage.source_subject}”</strong>
                </div>
                <p className="muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
                  {lineage.prior_email_count === 0
                    ? "No contacts have been sent or scheduled in the original campaign chain yet."
                    : priorFilterMode === "exclude"
                      ? `Excluding ${lineage.prior_email_count.toLocaleString()} ${lineage.prior_email_count === 1 ? "contact" : "contacts"} already sent or scheduled across ${lineage.chain_depth === 1 ? "the original campaign" : `all ${lineage.chain_depth} prior waves`}.`
                      : priorFilterMode === "only"
                        ? `Filtering table to only the ${lineage.prior_email_count.toLocaleString()} previously sent ${lineage.prior_email_count === 1 ? "contact" : "contacts"}.`
                        : `Showing all contacts including ${lineage.prior_email_count.toLocaleString()} previously sent (tagged “Sent before”).`}
                </p>
              </div>
              <div className="row" style={{ gap: 8 }}>
                {lineage.prior_email_count > 0 && (
                  <>
                    <div className="segmented" role="group" aria-label="Filter previously sent contacts in table">
                      <button
                        type="button"
                        className={priorFilterMode === "exclude" ? "segmented-active" : "quiet"}
                        disabled={pending || bulkPending}
                        onClick={() => changePriorFilterMode("exclude")}
                      >
                        Exclude prior ({lineage.prior_email_count.toLocaleString()})
                      </button>
                      <button
                        type="button"
                        className={priorFilterMode === "all" ? "segmented-active" : "quiet"}
                        disabled={pending || bulkPending}
                        onClick={() => changePriorFilterMode("all")}
                      >
                        Show all
                      </button>
                      <button
                        type="button"
                        className={priorFilterMode === "only" ? "segmented-active" : "quiet"}
                        disabled={pending || bulkPending}
                        onClick={() => changePriorFilterMode("only")}
                      >
                        Only prior ({lineage.prior_email_count.toLocaleString()})
                      </button>
                    </div>
                    <button
                      type="button"
                      className="secondary small"
                      disabled={pending}
                      onClick={() => setPriorDrawerOpen(true)}
                    >
                      <Icon name="users" size={14} />
                      View history
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="quiet small"
                  onClick={() => setStep("compose")}
                >
                  Edit copied message
                  <Icon name="arrowRight" size={14} />
                </button>
              </div>
            </div>
          )}

          <section className="card flush" aria-label="Select contacts">
            <SyncControls
              onCompleted={syncCompleted}
              initialSync={initialSync}
              summary={summary}
              matchingCount={count}
              filtered={hasAnyFilter || Boolean(activeExcludeCampaign || activeOnlyCampaign)}
            />

            <ContactFilterBar
              filters={filters}
              facets={facets}
              sort={sort}
              direction={direction}
              searchInputRef={searchInputRef}
              expanded={filtersExpanded}
              onExpandedChange={setFiltersExpanded}
              onChangeFilters={updateFilters}
              onChangeSort={next => {
                setSort(next);
                setPage(0);
              }}
              onChangeDirection={next => {
                setDirection(next);
                setPage(0);
              }}
              onClearAll={clearAllFilters}
            />

            {count > 0 && !contactError && (
              <div className="bulk-select-bar" aria-live="polite">
                <div className="bulk-select-left">
                  <span className="muted">
                    {hasAnyFilter
                      ? `${count.toLocaleString()} matching ${count === 1 ? "contact" : "contacts"}`
                      : `${count.toLocaleString()} total contacts`}
                    {eligibleOnPage.length > 0 ? ` · ${selectedOnPageCount} of ${eligibleOnPage.length} eligible on page selected` : ""}
                  </span>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="secondary small"
                    disabled={pending || loading || bulkPending || selected.length >= MAX_BULK_SELECT}
                    onClick={() => void selectAllMatching()}
                  >
                    {bulkPending
                      ? "Selecting matching…"
                      : `Select all ${Math.min(count, MAX_BULK_SELECT).toLocaleString()} matching`}
                  </button>
                  {selected.length > 0 && (
                    <button
                      type="button"
                      className="quiet small"
                      disabled={pending || bulkPending}
                      onClick={() => {
                        setSelected([]);
                        setAllowUnsubscribedIds([]);
                        setSelectedDetails({});
                        setSelectedEmails({});
                        setBulkNotice("");
                        edited();
                      }}
                    >
                      Clear selection ({selected.length})
                    </button>
                  )}
                </div>
              </div>
            )}

            {bulkNotice && (
              <div className="bulk-notice" role="status">
                <span>{bulkNotice}</span>
                <button type="button" className="quiet small" aria-label="Dismiss notice" onClick={() => setBulkNotice("")}>
                  ×
                </button>
              </div>
            )}

            {selected.length > 0 && (
              <details className="selected-drawer">
                <summary>
                  Review selected contacts ({selected.length} of 1,000 max)
                  {allowUnsubscribedIds.filter(id => selected.includes(id)).length > 0 && (
                    <> · {allowUnsubscribedIds.filter(id => selected.includes(id)).length} unsubscribed override</>
                  )}
                </summary>
                <div className="selected-chips">
                  {selected.map(id => {
                    const match = contacts.find(c => (c.contact_key || c.close_lead_id) === id || c.close_lead_id === id);
                    const name = selectedDetails[id] || (match ? formatSelectedLabel(match.contact_name, match.email, id) : id);
                    const isOverride = allowUnsubscribedIds.includes(id);
                    return (
                      <span className="selected-chip" key={id}>
                        <span>{name}</span>
                        {isOverride && <span className="tag tag-unsub">Unsubscribed</span>}
                        <button
                          type="button"
                          className="quiet"
                          disabled={pending}
                          aria-label={`Remove ${name}`}
                          onClick={() => deselectKey(id)}
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                </div>
              </details>
            )}

            <div className="contact-table" tabIndex={0} role="region" aria-label="Contact directory" aria-busy={loading}>
              {loading ? (
                <div className="empty-state" role="status">
                  Loading contacts…
                </div>
              ) : contactError ? (
                <div className="empty-state">
                  <p className="error" role="alert">
                    {contactError}
                  </p>
                  <button type="button" className="secondary" onClick={() => setRetry(retry + 1)}>
                    Try again
                  </button>
                </div>
              ) : !contacts.length ? (
                <div className="empty-state">
                  <h2>{hasAnyFilter ? "No matching contacts" : "No contacts to show"}</h2>
                  <p>
                    {hasAnyFilter
                      ? "Try adjusting or clearing your active filters."
                      : "Click Sync from Close above to import your contacts."}
                  </p>
                  {hasAnyFilter && (
                    <button type="button" className="secondary" onClick={clearAllFilters}>
                      Clear all filters
                    </button>
                  )}
                </div>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          aria-label={allOnPageSelected ? "Deselect all eligible contacts on this page" : "Select all eligible contacts on this page"}
                          title="Select/deselect eligible contacts on this page (skips unsubscribed)"
                          checked={allOnPageSelected}
                          disabled={pending || eligibleOnPage.length === 0}
                          onChange={e => toggleCurrentPage(e.target.checked)}
                        />
                      </th>
                      <th>Contact</th>
                      <th>Email</th>
                      <th>Company</th>
                      <th>Status &amp; Stage</th>
                      <th title="Close lead creation date">Created</th>
                      <th aria-label="Details" style={{ width: 48 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {contacts.map((c, idx) => {
                      const rowKey = c.contact_key || c.close_lead_id;
                      const checked = isRowSelected(rowKey, c.close_lead_id, c.is_primary_contact);
                      const canSelect = Boolean(c.email) && (checked || selected.length < MAX_BULK_SELECT);
                      const parsedName = parseContactName(c);
                      const displayName = parsedName.fullName || "Unnamed contact";
                      const inferredName = parsedName.inferredFromEmail ? parsedName.firstName : null;
                      const rowClasses = [
                        checked ? "selected" : "",
                        !c.email ? "row-disabled" : "",
                        activeRowIndex === idx ? "row-active" : "",
                      ]
                        .filter(Boolean)
                        .join(" ");
                      return (
                        <tr
                          key={rowKey}
                          ref={el => {
                            contactRowRefs.current[idx] = el;
                          }}
                          className={rowClasses || undefined}
                          onMouseEnter={() => setActiveRowIndex(idx)}
                        >
                          <td>
                            <input
                              aria-label={`Select ${formatSelectedLabel(c.contact_name, c.email, rowKey)}`}
                              title={
                                !c.email
                                  ? "A valid email address is required"
                                  : c.is_unsubscribed
                                    ? "Unsubscribed in Close — confirmation required to include"
                                    : "Click to select, or Shift+Click to select a range"
                              }
                              type="checkbox"
                              checked={checked}
                              disabled={pending || !canSelect}
                              onClick={e => {
                                if (e.shiftKey && lastClickedIndexRef.current !== null && lastClickedIndexRef.current !== idx) {
                                  e.preventDefault();
                                  applyRangeToggle(lastClickedIndexRef.current, idx, !checked);
                                  lastClickedIndexRef.current = idx;
                                  setActiveRowIndex(idx);
                                }
                              }}
                              onChange={e => {
                                requestToggleContact(c, e.target.checked);
                                lastClickedIndexRef.current = idx;
                                setActiveRowIndex(idx);
                              }}
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="contact-name-btn"
                              onClick={() => setDrawerContactKey(c.contact_key)}
                            >
                              {displayName}
                            </button>
                            {inferredName && (
                              <>
                                {" "}
                                <span className="email-type-tag" title="First name inferred from email address for personalization">
                                  From email
                                </span>
                              </>
                            )}
                            {c.contact_title && <small>{c.contact_title}</small>}
                          </td>
                          <td>
                            <span className="contact-email">
                              <span>{c.email || "No email address"}</span>
                              {c.email && c.email_type && <span className="email-type-tag">{c.email_type}</span>}
                              {c.is_unsubscribed && (
                                <span className="tag tag-unsub" title="Marked unsubscribed in Close CRM">
                                  Unsubscribed
                                </span>
                              )}
                              {lineage && !excludePriorSent && c.email && priorEmailSet.has(c.email.trim().toLowerCase()) && (
                                <span className="tag tag-prior" title="Already sent or scheduled in the original campaign chain">
                                  Sent before
                                </span>
                              )}
                            </span>
                          </td>
                          <td className="contact-company">
                            <div>{c.company_name || "—"}</div>
                            {(c.country || c.referral_source) && (
                              <small>
                                {[c.country, c.referral_source].filter(Boolean).join(" · ")}
                              </small>
                            )}
                          </td>
                          <td>
                            <div className="status-stage-cell">
                              {c.lead_status && <span className="tag">{c.lead_status}</span>}
                              {c.active_opportunity_stage ? (
                                <span className="tag tag-brand" title="Active Close opportunity stage">
                                  {c.active_opportunity_stage}
                                </span>
                              ) : c.has_opportunity ? (
                                <span className="tag" title="Closed Close opportunity">
                                  {c.opportunity_stages[0] || "Opportunity"}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="contact-date">
                            {c.close_created_at ? (
                              <time dateTime={c.close_created_at} title={new Date(c.close_created_at).toISOString()}>
                                {new Date(c.close_created_at).toLocaleDateString("en-GB", {
                                  timeZone: "UTC",
                                  year: "numeric",
                                  month: "short",
                                  day: "numeric",
                                })}
                              </time>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="quiet small"
                              aria-label={`View Close details for ${formatSelectedLabel(c.contact_name, c.email, rowKey)}`}
                              title="View full Close details"
                              onClick={() => setDrawerContactKey(c.contact_key)}
                            >
                              <Icon name="info" size={16} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="pagination">
              <span>
                {loading
                  ? "Updating contacts…"
                  : contactError
                    ? "Contacts unavailable"
                    : `Showing ${count.toLocaleString()} contacts · Page ${page + 1} of ${totalPages}`}
              </span>
              <div className="pagination-controls">
                <div className="page-size-picker">
                  <span>Rows</span>
                  <SelectMenu
                    ariaLabel="Contacts per page"
                    compact
                    align="right"
                    disabled={loading}
                    value={String(pageSize)}
                    onChange={changePageSize}
                    options={TABLE_PAGE_SIZES.map(n => ({ value: String(n), label: String(n) }))}
                  />
                </div>
                <nav className="pagination-pages" aria-label="Contact directory pages">
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading || page === 0}
                    onClick={() => goToPage(page - 1)}
                  >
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
                        className={entry === page ? "page-current" : "secondary"}
                        aria-current={entry === page ? "page" : undefined}
                        aria-label={`Page ${entry + 1}`}
                        disabled={loading || !!contactError || entry === page}
                        onClick={() => goToPage(entry)}
                      >
                        {entry + 1}
                      </button>
                    ),
                  )}
                  <button
                    type="button"
                    className="secondary"
                    disabled={loading || !!contactError || page + 1 >= totalPages}
                    onClick={() => goToPage(page + 1)}
                  >
                    Next
                  </button>
                </nav>
                {totalPages > 1 && (
                  <form
                    className="page-jump"
                    onSubmit={e => {
                      e.preventDefault();
                      const parsed = Number.parseInt(pageJump, 10);
                      if (Number.isFinite(parsed)) goToPage(parsed - 1);
                      else setPageJump(String(page + 1));
                    }}
                  >
                    <label>
                      <span>Go to</span>
                      <input
                        type="number"
                        min={1}
                        max={totalPages}
                        inputMode="numeric"
                        aria-label="Jump to page number"
                        disabled={loading || !!contactError}
                        value={pageJump}
                        onChange={e => setPageJump(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="secondary" disabled={loading || !!contactError}>
                      Go
                    </button>
                  </form>
                )}
              </div>
            </div>
          </section>

          <div className="sticky-action-bar">
            <div>
              <strong>
                {selected.length
                  ? `${selected.length} ${selected.length === 1 ? "contact" : "contacts"} selected`
                  : "Select at least one contact with an email address"}
              </strong>
              <div>
                <small>Up to 1,000 contacts per campaign · Personalize each message on the next step</small>
              </div>
            </div>
            <div className="row">
              {selected.length > 0 && (
                <button
                  type="button"
                  className="quiet"
                  disabled={pending}
                  onClick={() => {
                    setSelected([]);
                    setAllowUnsubscribedIds([]);
                    setSelectedDetails({});
                    setSelectedEmails({});
                    setBulkNotice("");
                    edited();
                  }}
                >
                  Clear all
                </button>
              )}
              <button type="button" disabled={pending || !selected.length} onClick={() => setStep("compose")}>
                Continue to compose
                <Icon name="arrowRight" size={16} />
              </button>
            </div>
          </div>
        </>
      )}

      {/* STEP 2: Full-Width Compose & Live Preview */}
      {step === "compose" && (
        <>
          <div className="compose-summary-strip">
            <div className="row">
              <span className="ic">
                <Icon name="users" size={18} />
              </span>
              <div>
                <strong>
                  {selected.length} {selected.length === 1 ? "contact" : "contacts"} selected
                </strong>
                <div className="muted">
                  {selected.length
                    ? "Each selected email receives its own personalized message."
                    : "Select at least one contact before creating a saved preview."}
                </div>
              </div>
            </div>
            <button type="button" className="secondary small" onClick={() => setStep("contacts")}>
              <Icon name="arrowLeft" size={14} />
              Change contacts
            </button>
          </div>

          <section className="card">
            <div className="card-head">
              <div>
                <h2>Message content</h2>
                <p>Click any Close variable below to insert it into your subject or body. You’ll review every rendered email next.</p>
              </div>
              <div className="segmented" role="group" aria-label="Message format">
                <button
                  type="button"
                  className={!isHtml ? "segmented-active" : "quiet"}
                  disabled={pending}
                  onClick={() => switchMode(false)}
                >
                  Plain text
                </button>
                <button
                  type="button"
                  className={isHtml ? "segmented-active" : "quiet"}
                  disabled={pending}
                  onClick={() => switchMode(true)}
                >
                  HTML &amp; visuals
                </button>
              </div>
            </div>

            <div className="variable-bar" role="group" aria-label="Insert merge variable">
              <span className="variable-bar-label">Insert variable:</span>
              {MERGE_VARIABLES.map(v => (
                <button
                  key={v.key}
                  type="button"
                  className="variable-pill"
                  disabled={pending}
                  title={`Insert {{${v.key}}} (${v.label})`}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => insertVariable(v.key)}
                >
                  <code>{`{{${v.key}}}`}</code>
                </button>
              ))}
            </div>

            <label>
              Subject <span className="input-count">{subject.length}/998</span>
              <input
                ref={subjectInputRef}
                maxLength={998}
                disabled={pending}
                value={subject}
                onFocus={() => {
                  activeFieldRef.current = "subject";
                }}
                onChange={e => {
                  setSubject(e.target.value);
                  edited();
                }}
              />
            </label>

            {isHtml ? (
              <>
                <div className="html-toolbar">
                  <div className="segmented" role="group" aria-label="HTML editor layout">
                    <button
                      type="button"
                      className={htmlPane === "split" ? "segmented-active" : "quiet"}
                      onClick={() => setHtmlPane("split")}
                    >
                      Split view
                    </button>
                    <button
                      type="button"
                      className={htmlPane === "code" ? "segmented-active" : "quiet"}
                      onClick={() => setHtmlPane("code")}
                    >
                      <Icon name="code" size={14} />
                      HTML code
                    </button>
                    <button
                      type="button"
                      className={htmlPane === "preview" ? "segmented-active" : "quiet"}
                      onClick={() => setHtmlPane("preview")}
                    >
                      <Icon name="eye" size={14} />
                      Preview only
                    </button>
                  </div>
                  <div className="row">
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".html,.htm,.svg"
                      className="visually-hidden"
                      onChange={e => {
                        void importSourceFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button"
                      className="secondary small"
                      disabled={pending || importing}
                      onClick={() => importInputRef.current?.click()}
                    >
                      <Icon name="upload" size={14} />
                      {importing ? "Importing…" : "Import .html / .svg"}
                    </button>
                  </div>
                </div>

                {importStatus && (
                  <p className="notice notice-success" role="status">
                    {importStatus}
                  </p>
                )}
                {importError && (
                  <p className="error" role="alert">
                    {importError}
                  </p>
                )}

                <div className={`compose-split view-${htmlPane}`}>
                  {htmlPane !== "preview" && (
                    <div>
                      <label style={{ marginBottom: 4 }}>
                        HTML source{" "}
                        <span className="input-count">
                          {body.length.toLocaleString()}/{maxBodyLength.toLocaleString()}
                        </span>
                        <textarea
                          ref={textareaRef}
                          className="code-editor"
                          maxLength={maxBodyLength}
                          disabled={pending}
                          value={body}
                          onFocus={() => {
                            activeFieldRef.current = "body";
                          }}
                          onChange={e => {
                            setBody(e.target.value);
                            edited();
                          }}
                        />
                      </label>
                      <p className="field-help">
                        Placeholders are HTML-escaped automatically. Embedded base64 images are auto-extracted to CID on import.
                      </p>
                    </div>
                  )}
                  {htmlPane !== "code" && (
                    <div>
                      <HtmlPreview html={samplePreviewHtml} inlineFiles={inlineFiles} title="Live HTML email preview" />
                      <p className="field-help">
                        Sample values shown for Close merge variables.
                      </p>
                    </div>
                  )}
                </div>

                {htmlWarnings.length > 0 && (
                  <div className="warning" role="status">
                    <strong>Email client compatibility notes</strong>
                    <ul>
                      {htmlWarnings.map(w => (
                        <li key={w.code}>{w.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : (
              <>
                <label>
                  Message{" "}
                  <span className="input-count">
                    {body.length.toLocaleString()}/{maxBodyLength.toLocaleString()}
                  </span>
                  <textarea
                    ref={textareaRef}
                    className="plain-editor"
                    maxLength={maxBodyLength}
                    disabled={pending}
                    value={body}
                    onFocus={() => {
                      activeFieldRef.current = "body";
                    }}
                    onChange={e => {
                      setBody(e.target.value);
                      edited();
                    }}
                  />
                </label>
                <p className="field-help">
                  Sent as clean plain text via Microsoft Outlook. Line breaks are preserved exactly.
                </p>
              </>
            )}
          </section>

          {isHtml && (
            <details className="disclosure" open={inlineAttachmentIds.length > 0}>
              <summary>
                <span className="disclosure-title">
                  <Icon name="image" size={16} />
                  <span>Embedded visuals (CID)</span>
                </span>
                <span className={`tag${inlineAttachmentIds.length > 0 ? " tag-brand" : ""}`}>
                  {inlineAttachmentIds.length > 0
                    ? `${inlineAttachmentIds.length} ${inlineAttachmentIds.length === 1 ? "visual" : "visuals"}`
                    : "GIF, PNG, JPEG, WebP, SVG"}
                </span>
              </summary>
              <div className="disclosure-body">
                <InlineMediaFields
                  ids={inlineAttachmentIds}
                  onChange={next => {
                    setInlineAttachmentIds(next);
                    edited();
                  }}
                  onInsert={insertAtCursor}
                  onFilesChange={setInlineFiles}
                  otherFileCount={delivery.attachmentIds.length}
                  otherFileBytes={0}
                  disabled={pending}
                  onBusy={setInlineBusy}
                />
              </div>
            </details>
          )}

          <details className="disclosure" open={delivery.cc.length > 0 || delivery.attachmentIds.length > 0}>
            <summary>
              <span className="disclosure-title">
                <Icon name="paperclip" size={16} />
                <span>CC &amp; file attachments</span>
              </span>
              <span className={`tag${deliveryBadgeText ? " tag-brand" : ""}`}>
                {deliveryBadgeText || "Optional defaults"}
              </span>
            </summary>
            <div className="disclosure-body">
              <p className="field-help" style={{ marginTop: 0, marginBottom: 14 }}>
                Applied to every personalized email. You can override CC or attachments per recipient on the review page.
              </p>
              <DeliveryFields
                value={delivery}
                onChange={value => {
                  setDelivery(value);
                  edited();
                }}
                disabled={pending}
                onBusy={setDeliveryBusy}
              />
              {delivery.cc.length > 0 && (
                <p className="notice">Each CC address will receive a separate copy for every selected contact.</p>
              )}
            </div>
          </details>

          {draft && (
            <p className="field-help" style={{ marginBottom: 12 }}>
              {switchingFormat
                ? "Switching between Plain text and HTML will reset customized recipient messages to the updated template."
                : "Customized messages are preserved for retained recipients with the same email address."}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          <div className="sticky-action-bar">
            <div>
              <strong>{draft ? "Save draft changes" : "Ready to review"}</strong>
              <div>
                <small>Saves a reviewed draft. Nothing is sent until you confirm on the next screen.</small>
              </div>
            </div>
            <div className="row">
              <button type="button" className="secondary" disabled={pending || deliveryBusy || inlineBusy || importing} onClick={() => setStep("contacts")}>
                <Icon name="arrowLeft" size={15} />
                Back to contacts
              </button>
              {draft && (
                <button
                  type="button"
                  className="quiet"
                  disabled={pending || deliveryBusy || inlineBusy || importing}
                  onClick={() => router.push(`/campaigns/${draft.id}`)}
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                disabled={
                  pending ||
                  deliveryBusy ||
                  inlineBusy ||
                  importing ||
                  !selected.length ||
                  !requestId ||
                  !subject.trim() ||
                  !body.trim()
                }
                onClick={save}
              >
                {pending ? "Saving preview…" : draft ? "Save changes & review" : "Create saved preview"}
                <Icon name="arrowRight" size={16} />
              </button>
            </div>
          </div>
        </>
      )}
      <ContactDetailDrawer
        contactKey={drawerContactKey}
        isSelected={key => selected.includes(key)}
        onClose={() => setDrawerContactKey(null)}
        onOpenContact={key => setDrawerContactKey(key)}
        onToggleSelect={contact => requestToggleContact(contact)}
      />

      <PriorRecipientsDrawer
        open={priorDrawerOpen}
        sourceCampaignId={lineage?.source_campaign_id ?? null}
        excludePriorSent={excludePriorSent}
        isSelected={(key, closeLeadId) => isRowSelected(key, closeLeadId, key === closeLeadId)}
        onClose={() => setPriorDrawerOpen(false)}
        onToggleExclude={() => changePriorFilterMode(excludePriorSent ? "all" : "exclude")}
        onToggleSelectRecipient={togglePriorRecipientFromDrawer}
      />

      {unsubConfirm && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsub-confirm-title"
          onClick={e => {
            if (e.target === e.currentTarget) setUnsubConfirm(null);
          }}
        >
          <div className="confirm-modal-card">
            <div className="confirm-modal-head">
              <div className="row">
                <span className="tag tag-unsub">Unsubscribed in Close</span>
              </div>
              <button type="button" className="quiet" aria-label="Cancel" onClick={() => setUnsubConfirm(null)}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="confirm-modal-body">
              <h2 id="unsub-confirm-title" style={{ margin: "0 0 8px" }}>
                Include unsubscribed contact?
              </h2>
              <p style={{ margin: "0 0 8px" }}>
                <strong>{unsubConfirm.name}</strong> ({unsubConfirm.email}) is marked as{" "}
                <strong>Unsubscribed</strong> in Close CRM and is automatically excluded from campaigns.
              </p>
              <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
                Confirm only if you have permission to email this contact for this campaign. Global workspace suppressions remain enforced.
              </p>
            </div>
            <div className="confirm-modal-foot">
              <button type="button" className="secondary" onClick={() => setUnsubConfirm(null)}>
                Cancel
              </button>
              <button type="button" onClick={confirmIncludeUnsubscribed}>
                Include anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
