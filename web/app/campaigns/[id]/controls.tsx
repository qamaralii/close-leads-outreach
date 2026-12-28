"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { confirm, scheduleCampaign } from "../../actions";
import { useReview } from "./message";
import { ScheduleFields, completeSchedule, type ScheduleInput } from "./schedule-fields";
import { scheduleLocalTime } from "@/lib/scheduling";
import { Icon } from "../../icons";

export function Controls({
  id,
  revision,
  draft,
  blocked = false,
  scheduled = false,
  scheduledAt,
  timezone,
  locked = false,
  polling = true,
}: {
  id: string;
  revision: number;
  draft: boolean;
  blocked?: boolean;
  scheduled?: boolean;
  scheduledAt?: string | null;
  timezone?: string | null;
  locked?: boolean;
  polling?: boolean;
}) {
  const router = useRouter();
  const [error, action, pending] = useActionState(confirm, "");
  const { editing } = useReview();
  const [reviewed, setReviewed] = useState(false);
  const [sendMode, setSendMode] = useState<"now" | "scheduled">("now");
  const [schedule, setSchedule] = useState<ScheduleInput>({
    localTime: scheduledAt && timezone ? scheduleLocalTime(scheduledAt, timezone) : "",
    timezone: timezone ?? "",
    instant: scheduledAt ?? "",
  });
  const [operationId, setOperationId] = useState("");

  useEffect(() => {
    setOperationId(crypto.randomUUID());
    if (!timezone) {
      setSchedule(value => ({ ...value, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }));
    }
  }, [timezone]);

  function changed(value: ScheduleInput) {
    setSchedule(value);
    setReviewed(false);
    setOperationId(crypto.randomUUID());
  }

  useEffect(() => {
    setReviewed(false);
  }, [revision, editing]);

  useEffect(() => {
    if (error) setReviewed(false);
  }, [error]);

  useEffect(() => {
    if (!draft && polling) {
      const timer = setInterval(() => router.refresh(), 10000);
      return () => clearInterval(timer);
    }
  }, [draft, polling, router]);

  if (scheduled && scheduledAt && timezone) {
    return (
      <ScheduleManagement
        id={id}
        revision={revision}
        blocked={blocked}
        locked={locked}
        scheduledAt={scheduledAt}
        schedule={schedule}
        changed={changed}
        operationId={operationId}
      />
    );
  }

  if (!draft) {
    return (
      <p className="field-help" style={{ marginTop: 14 }}>
        {polling ? "Live status refreshes every 10 seconds. " : ""}
        Microsoft acceptance is shown as submitted; it is not a delivery receipt.
      </p>
    );
  }

  if (blocked) {
    return (
      <p className="warning" style={{ marginTop: 14 }}>
        Confirmation is unavailable. Check the reviewed sender and attachment availability above.
      </p>
    );
  }

  return (
    <form className="review-confirmation" action={action}>
      <input type="hidden" name="campaignId" value={id} />
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="operationId" value={operationId} />
      <input type="hidden" name="sendMode" value={sendMode} />

      <div className="choices" role="radiogroup" aria-label="Delivery timing">
        <label className={`choice${sendMode === "now" ? " active" : ""}`}>
          <input
            type="radio"
            name="sendModeChoice"
            checked={sendMode === "now"}
            disabled={pending || !!editing}
            onChange={() => {
              setSendMode("now");
              setReviewed(false);
              setOperationId(crypto.randomUUID());
            }}
          />
          <span>
            <strong>Send now</strong>
            <span>Queue all reviewed recipients for immediate sequential delivery.</span>
          </span>
        </label>
        <label className={`choice${sendMode === "scheduled" ? " active" : ""}`}>
          <input
            type="radio"
            name="sendModeChoice"
            checked={sendMode === "scheduled"}
            disabled={pending || !!editing}
            onChange={() => {
              setSendMode("scheduled");
              setReviewed(false);
              setOperationId(crypto.randomUUID());
            }}
          />
          <span>
            <strong>Schedule for later</strong>
            <span>Choose a future date, time, and time zone. Editable until send time.</span>
          </span>
        </label>
      </div>

      {sendMode === "scheduled" && <ScheduleFields value={schedule} onChange={changed} disabled={pending || !!editing} />}

      <label className="check-line">
        <input
          type="checkbox"
          name="reviewed"
          value="yes"
          checked={reviewed}
          onChange={e => setReviewed(e.target.checked)}
          disabled={pending || !!editing}
          required
        />
        <span>
          I reviewed the saved recipients, sender, messages, CC addresses, and attachments
          {sendMode === "scheduled" ? ", including the scheduled send time," : ""} and confirm{" "}
          {sendMode === "scheduled" ? "this schedule" : "sending"}.
        </span>
      </label>

      {editing && <p className="field-help">Save or cancel your message or delivery edit below before confirming.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button disabled={pending || !!editing || !reviewed || !operationId}>
          <Icon name={sendMode === "scheduled" ? "calendar" : "send"} size={15} />
          {pending ? "Confirming…" : sendMode === "scheduled" ? "Confirm schedule" : "Confirm & send"}
        </button>
      </div>
    </form>
  );
}

function ScheduleManagement({
  id,
  revision,
  blocked,
  locked,
  scheduledAt,
  schedule,
  changed,
  operationId,
}: {
  id: string;
  revision: number;
  blocked: boolean;
  locked: boolean;
  scheduledAt: string;
  schedule: ScheduleInput;
  changed: (value: ScheduleInput) => void;
  operationId: string;
}) {
  const router = useRouter();
  const [rescheduling, setRescheduling] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [due, setDue] = useState(locked);

  useEffect(() => {
    const update = () => setDue(Date.now() >= Date.parse(scheduledAt));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [scheduledAt]);

  async function manage(operation: "withdraw" | "reschedule", edit = false) {
    setPending(true);
    setError("");
    try {
      const result = await scheduleCampaign({
        campaignId: id,
        revision,
        operationId,
        operation,
        ...(operation === "reschedule" ? { schedule: completeSchedule(schedule) } : {}),
      });
      if (result.error) setError(result.error);
      else {
        setRescheduling(false);
        if (edit) router.push(`/campaigns/${id}/edit`);
        router.refresh();
      }
    } catch {
      setError("Response lost. Retry unchanged input or refresh to check the schedule.");
    } finally {
      setPending(false);
    }
  }

  if (due) {
    return (
      <div className="review-confirmation">
        <p className="notice">
          The scheduled time has arrived. Sending is eligible to start; this campaign can no longer be rescheduled or returned to draft.
        </p>
        <p className="field-help">Activity refreshes every 10 seconds. Check Outlook if the sender is blocked.</p>
      </div>
    );
  }

  return (
    <div className="review-confirmation">
      <p className="field-help" style={{ marginTop: 0, marginBottom: 12 }}>
        You can change this schedule until its send time. Cancelling or editing returns it to draft and removes it from the send queue.
      </p>
      {rescheduling ? (
        <form
          onSubmit={e => {
            e.preventDefault();
            void manage("reschedule");
          }}
        >
          <ScheduleFields value={schedule} onChange={changed} disabled={pending} />
          <div className="row" style={{ marginTop: 12 }}>
            <button disabled={pending || blocked || !operationId}>Confirm new schedule</button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => {
                setRescheduling(false);
                setError("");
              }}
            >
              Keep current schedule
            </button>
          </div>
        </form>
      ) : (
        <div className="row">
          <button
            className="secondary small"
            disabled={pending || blocked || !operationId}
            onClick={() => setRescheduling(true)}
          >
            <Icon name="calendar" size={14} />
            Reschedule
          </button>
          <button
            className="secondary small"
            disabled={pending || !operationId}
            onClick={() => {
              void manage("withdraw", true);
            }}
          >
            <Icon name="edit" size={14} />
            Edit campaign
          </button>
          <button
            className="danger small"
            disabled={pending || !operationId}
            onClick={() => {
              void manage("withdraw");
            }}
          >
            Cancel schedule
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
