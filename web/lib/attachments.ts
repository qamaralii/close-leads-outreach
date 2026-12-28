import "server-only";
import { adminClient } from "./supabase";
import { ATTACHMENT_BUCKET, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type Attachment } from "./delivery";
import { isInlineMediaType } from "./html-email";
import { createHash } from "node:crypto";

export async function loadAttachments(userId: string, ids: string[]): Promise<Attachment[]> {
  if (!ids.length) return [];
  const files: Attachment[] = [];
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50);
    const { data, error } = await adminClient().from("outreach_attachments").select("id,name,size_bytes,content_type").eq("created_by", userId).eq("status", "ready").in("id", batch);
    if (error || data?.length !== batch.length) throw Error("One or more attachments are unavailable. Remove them or upload again.");
    files.push(...data);
  }
  return ids.map(id => files.find(file => file.id === id)!);
}
export async function validateAttachments(userId: string, ids: string[], inlineIds: string[] = []) {
  const allIds = [...ids, ...inlineIds];
  if (allIds.length > MAX_ATTACHMENTS) throw Error("Combined attachments and inline visuals cannot exceed 20 files per email.");
  if (new Set(allIds).size !== allIds.length) throw Error("Duplicate or overlapping attachment and inline visual IDs.");
  const files = await loadAttachments(userId, allIds);
  if (files.reduce((sum, f) => sum + f.size_bytes, 0) > MAX_ATTACHMENT_BYTES) throw Error("Combined attachments and inline visuals exceed 25 MB per email.");
  if (new Set(files.map(f => f.name.toLowerCase())).size !== files.length) throw Error("Use distinct filenames across attachments and inline visuals.");
  const inlineSet = new Set(inlineIds);
  for (const file of files) {
    if (inlineSet.has(file.id) && !isInlineMediaType(file.content_type)) {
      throw Error("Inline visuals must be GIF, PNG, JPEG, WebP, or SVG files.");
    }
  }
  return files;
}
export async function verifiedFile(userId: string, file: Attachment & { sha256: string | null }) {
  const { data, error } = await adminClient().storage.from(ATTACHMENT_BUCKET).download(`files/${userId}/${file.id}`);
  if (error || !data || data.size !== file.size_bytes) throw Error("Attachment is missing or changed.");
  const bytes = Buffer.from(await data.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw Error("Attachment is missing or changed.");
  return bytes;
}
