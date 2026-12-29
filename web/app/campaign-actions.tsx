"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { deleteDraft, duplicateCampaign } from "./actions";
import { Icon } from "./icons";

export function DuplicateCampaignButton({
  campaignId,
  label = "Duplicate",
  compact = false,
}: {
  campaignId: string;
  label?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function handleDuplicate() {
    setError("");
    startTransition(async () => {
      try {
        const res = await duplicateCampaign(campaignId);
        if (res.campaignId) {
          router.push(`/campaigns/${res.campaignId}/edit`);
        } else {
          setError(res.error || "Could not duplicate campaign.");
        }
      } catch {
        setError("Could not duplicate campaign. Try again.");
      }
    });
  }

  return (
    <>
      <button
        type="button"
        className={`secondary${compact ? " small" : ""}`}
        disabled={isPending}
        title="Autosave a new draft from this campaign with previously sent contacts excluded by default"
        onClick={e => {
          e.stopPropagation();
          handleDuplicate();
        }}
      >
        <Icon name="copy" size={compact ? 14 : 15} />
        {isPending ? "Duplicating…" : label}
      </button>

      {error && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Duplicate error"
          onClick={e => {
            if (e.target === e.currentTarget) setError("");
          }}
        >
          <div className="confirm-modal-card">
            <div className="confirm-modal-head">
              <strong>Could not duplicate campaign</strong>
              <button type="button" className="quiet" aria-label="Close" onClick={() => setError("")}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="confirm-modal-body">
              <p style={{ margin: 0 }}>{error}</p>
            </div>
            <div className="confirm-modal-foot">
              <button type="button" className="secondary" onClick={() => setError("")}>
                OK
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function DeleteDraftButton({
  campaignId,
  subject,
  redirectToHome = false,
  compact = false,
}: {
  campaignId: string;
  subject: string;
  redirectToHome?: boolean;
  compact?: boolean;
}) {
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState("");

  function handleDelete() {
    setError("");
    startTransition(async () => {
      try {
        const res = await deleteDraft(campaignId);
        if (res.ok) {
          setConfirmOpen(false);
          if (redirectToHome) router.push("/");
          else router.refresh();
        } else {
          setError(res.error || "Could not delete draft.");
        }
      } catch {
        setError("Could not delete draft. Try again.");
      }
    });
  }

  return (
    <>
      <button
        type="button"
        className={`quiet${compact ? " small" : ""}`}
        aria-label={`Delete draft ${subject}`}
        title="Delete unsent draft"
        disabled={isPending}
        onClick={e => {
          e.stopPropagation();
          setError("");
          setConfirmOpen(true);
        }}
      >
        <Icon name="trash" size={compact ? 14 : 15} />
        {!compact && "Delete draft"}
      </button>

      {confirmOpen && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby={`delete-draft-title-${campaignId}`}
          onClick={e => {
            if (e.target === e.currentTarget && !isPending) setConfirmOpen(false);
          }}
        >
          <div className="confirm-modal-card">
            <div className="confirm-modal-head">
              <span className="tag tag-unsub">Delete draft</span>
              <button
                type="button"
                className="quiet"
                aria-label="Cancel"
                disabled={isPending}
                onClick={() => setConfirmOpen(false)}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="confirm-modal-body">
              <h2 id={`delete-draft-title-${campaignId}`} style={{ margin: "0 0 8px" }}>
                Delete this draft campaign?
              </h2>
              <p style={{ margin: "0 0 8px" }}>
                <strong>“{subject}”</strong> will be permanently removed. No emails have been sent or scheduled for this draft.
              </p>
              {error && (
                <p className="error" role="alert" style={{ marginTop: 10 }}>
                  {error}
                </p>
              )}
            </div>
            <div className="confirm-modal-foot">
              <button
                type="button"
                className="secondary"
                disabled={isPending}
                onClick={() => setConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                disabled={isPending}
                onClick={handleDelete}
              >
                {isPending ? "Deleting…" : "Delete draft"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
