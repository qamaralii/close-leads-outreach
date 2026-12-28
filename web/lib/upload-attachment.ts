import type { Attachment } from "./delivery";

export async function uploadAttachmentBlob(
  id: string,
  name: string,
  contentType: string,
  bytes: Uint8Array,
): Promise<Attachment> {
  const start = await fetch("/api/attachments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name, size: bytes.byteLength, contentType }),
  });
  const data = await start.json();
  if (!start.ok) throw Error(data.error || "Upload unavailable.");
  if (!data.ready) {
    const putHeaders: Record<string, string> = { "Content-Type": contentType };
    for (const [headerName, headerValue] of Object.entries(data.uploadHeaders ?? {})) {
      putHeaders[headerName] = String(headerValue);
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const put = await fetch(data.uploadUrl, {
      method: "PUT",
      headers: putHeaders,
      body: new Blob([copy], { type: contentType }),
    });
    if (!put.ok && put.status !== 409) {
      const text = await put.text().catch(() => "");
      if (!(put.status === 400 && text.includes("Duplicate"))) {
        throw Error(`Could not upload ${name}. Retry importing the file.`);
      }
    }
  }
  const finish = await fetch(`/api/attachments/${id}`, { method: "POST" });
  const result = await finish.json();
  if (!finish.ok) throw Error(result.error || `Could not verify ${name}.`);
  return result.file as Attachment;
}
