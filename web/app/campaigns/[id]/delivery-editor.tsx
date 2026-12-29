"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { editDelivery } from "../../actions";
import { DeliveryFields } from "../../delivery-fields";
import { SelectMenu } from "../../select-menu";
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
        <div className="filter-field" style={{ marginBottom: 14 }}>
          <label htmlFor={`${fieldId}-cc`} style={{ margin: 0 }}>CC source</label>
          <SelectMenu<"default" | "custom">
            id={`${fieldId}-cc`}
            ariaLabel="CC source"
            disabled={pending || busy}
            value={cc === null ? "default" : "custom"}
            onChange={next => {
              setCc(next === "default" ? null : [...actual.cc]);
              changed();
            }}
            options={[
              { value: "default", label: "Use campaign defaults" },
              { value: "custom", label: "Customize CC" },
            ]}
          />
        </div>
        <div className="filter-field" style={{ marginBottom: 14 }}>
          <label htmlFor={`${fieldId}-attachments`} style={{ margin: 0 }}>Attachment source</label>
          <SelectMenu<"default" | "custom">
            id={`${fieldId}-attachments`}
            ariaLabel="Attachment source"
            disabled={pending || busy}
            value={ids === null ? "default" : "custom"}
            onChange={next => {
              setIds(next === "default" ? null : [...actual.attachmentIds]);
              changed();
            }}
            options={[
              { value: "default", label: "Use campaign defaults" },
              { value: "custom", label: "Customize attachments" },
            ]}
          />
        </div>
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
