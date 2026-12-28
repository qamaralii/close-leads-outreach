"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { editDelivery } from "../../actions";
import { DeliveryFields } from "../../delivery-fields";
import { useReview } from "./message";
import { effectiveDelivery, type Delivery } from "@/lib/delivery";

export function RecipientDeliveryEditor({
  campaignId,
  revision,
  recipientId,
  to,
  defaults,
  ccOverride,
  attachmentOverride,
}: {
  campaignId: string;
  revision: number;
  recipientId: string;
  to: string;
  defaults: Delivery;
  ccOverride: string[] | null;
  attachmentOverride: string[] | null;
}) {
  const router = useRouter();
  const { setEditing } = useReview();
  const fieldId = useId();
  const [cc, setCc] = useState(ccOverride);
  const [ids, setIds] = useState(attachmentOverride);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editId, setEditId] = useState(() => crypto.randomUUID());
  const actual = effectiveDelivery(defaults, ccOverride, attachmentOverride, to);

  function changed() {
    setEditId(crypto.randomUUID());
  }

  async function save() {
    setPending(true);
    setError("");
    try {
      const result = await editDelivery({ campaignId, revision, recipientId, editId, cc, attachmentIds: ids });
      if (result.error) setError(result.error);
      else {
        setEditing(null);
        router.refresh();
      }
    } catch {
      setError("Response lost. Retry unchanged settings or refresh to check the saved version.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="stage-edit-panel">
      <h3>Delivery overrides for {to}</h3>
      <div className="schedule-grid" style={{ marginTop: 10 }}>
        <label htmlFor={`${fieldId}-cc`}>
          CC source
          <select
            id={`${fieldId}-cc`}
            disabled={pending || busy}
            value={cc === null ? "default" : "custom"}
            onChange={e => {
              setCc(e.target.value === "default" ? null : [...actual.cc]);
              changed();
            }}
          >
            <option value="default">Use campaign defaults</option>
            <option value="custom">Customize CC</option>
          </select>
        </label>
        <label htmlFor={`${fieldId}-attachments`}>
          Attachment source
          <select
            id={`${fieldId}-attachments`}
            disabled={pending || busy}
            value={ids === null ? "default" : "custom"}
            onChange={e => {
              setIds(e.target.value === "default" ? null : [...actual.attachmentIds]);
              changed();
            }}
          >
            <option value="default">Use campaign defaults</option>
            <option value="custom">Customize attachments</option>
          </select>
        </label>
      </div>

      <DeliveryFields
        value={{ cc: cc ?? defaults.cc, attachmentIds: ids ?? defaults.attachmentIds }}
        onChange={value => {
          if (JSON.stringify(value.cc) !== JSON.stringify(cc ?? defaults.cc)) setCc(value.cc);
          if (JSON.stringify(value.attachmentIds) !== JSON.stringify(ids ?? defaults.attachmentIds)) setIds(value.attachmentIds);
          changed();
        }}
        disabled={pending}
        onBusy={setBusy}
      />

      <p className="field-help">
        Editing a list creates a recipient-specific override. An empty customized list sends without CC or attachments.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row" style={{ marginTop: 12 }}>
        <button type="button" className="small" disabled={pending || busy || !editId} onClick={save}>
          {pending ? "Saving…" : "Save delivery overrides"}
        </button>
        <button type="button" className="secondary small" disabled={pending || busy} onClick={() => setEditing(null)}>
          Cancel
        </button>
      </div>
    </div>
  );
}
