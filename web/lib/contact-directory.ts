import type { SupabaseClient } from "@supabase/supabase-js";

export const contactSortColumns = { name: "name_sort", company: "company_sort", created: "close_created_at" } as const;
export type ContactSort = keyof typeof contactSortColumns;
export type SortDirection = "asc" | "desc";

export function contactDirectoryQuery(db: SupabaseClient, params: URLSearchParams) {
  const raw = Number(params.get("page") ?? 0);
  const page = Number.isSafeInteger(raw) && raw >= 0 ? Math.min(raw, 10000) : 0;
  const sort = params.get("sort") ?? "name";
  const column = Object.prototype.hasOwnProperty.call(contactSortColumns, sort)
    ? contactSortColumns[sort as ContactSort] : contactSortColumns.name;
  const ascending = params.get("direction") !== "desc";
  const search = (params.get("q") ?? "").trim().slice(0, 100).replace(/[%_,().\\]/g, " ");
  let query = db.from("close_contact_directory").select("contact_key,close_lead_id,close_contact_id,company_name,contact_name,contact_title,email,email_type,is_primary_contact,close_created_at", { count: "exact" });
  if (search) query = query.or(`company_name.ilike.%${search}%,contact_name.ilike.%${search}%,email.ilike.%${search}%`);
  return query.order(column, { ascending, nullsFirst: false }).order("contact_key", { ascending: true }).range(page * 25, page * 25 + 24);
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
