import { i18n } from "@lingui/core";
import { useContext, useEffect } from "react";
import { useAuiState } from "@assistant-ui/react";
import { notify } from "@/lib/notify";
import { api, type FlagKind, type ReplyFeedback } from "@/lib/api";
import { useFeedbackFormStore } from "@/apps/chat/chatActionBar";
import { ChatAgeBandContext } from "@/apps/chat/chatThreadContexts";

type Reason = NonNullable<ReplyFeedback["reasons"]>[number];

// FEED-01's fixed five reasons, in the words the old reasons row used, plus
// CHAT-22's three report kinds (refused, hurtful, other). One list serves the
// thumbs-down form and the "Report a problem" action, so there is one form.
// `reason` is the spec's reason value; `kind` is the report kind stored beside it.
export const FEEDBACK_REASONS: ReadonlyArray<{ label: string; reason?: Reason; kind?: FlagKind }> = [
  { label: "Wrong", reason: "wrong" },
  { label: "Too long", reason: "too_long" },
  { label: "Didn't listen", reason: "did_not_listen" },
  { label: "Off topic", reason: "off" },
  { label: "Unsafe", reason: "unsafe" },
  { label: "Refused when it should not have", kind: "refused" },
  { label: "Hurtful", kind: "hurtful" },
  { label: "Other", kind: "other" },
];
const LABELS = FEEDBACK_REASONS.map((reason) => reason.label);
const THANKS_MS = 2500;

/** ELEMENTS-ADOPT-02: the data and handlers for the kit's feedback-dialog
 * under one reply after a thumbs-down, or null when it is closed. The
 * Element itself is rendered as it ships by the message footer slot
 * (chatThreadSlots.tsx). Adults and teens only: a child's rating stays one
 * tap (FEED-01), and the hub refuses a child's reasons or note anyway. A
 * teen's note is private to the teen (only its writer reads it back). */
export function useReplyFeedbackForm() {
  const band = useContext(ChatAgeBandContext);
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const negative = useAuiState((s) => s.message.metadata?.submittedFeedback?.type === "negative");
  const form = useFeedbackFormStore((s) => (turnId ? s.open[turnId] : undefined));
  const update = useFeedbackFormStore((s) => s.update);
  const close = useFeedbackFormStore((s) => s.close);
  const sent = form?.sent === true;

  useEffect(() => {
    if (!sent || !turnId) return;
    const timer = setTimeout(() => close(turnId), THANKS_MS);
    return () => clearTimeout(timer);
  }, [sent, turnId, close]);

  if (band === "child" || !turnId || !form || !negative) return null;

  return {
    reasons: LABELS,
    selected: form.selected,
    note: form.note,
    sent: form.sent,
    onToggleReason: (label: string) =>
      update(turnId, { selected: form.selected.includes(label) ? form.selected.filter((item) => item !== label) : [...form.selected, label] }),
    onNoteChange: (value: string) => update(turnId, { note: value.slice(0, 1000) }),
    // FEEDBACK-CANCEL-01: closes the form and keeps the thumbs-down already
    // stored; tapping the lit thumb is what takes the rating back.
    onCancel: () => close(turnId),
    onSubmit: () => {
      const picked = FEEDBACK_REASONS.filter((reason) => form.selected.includes(reason.label));
      const reasons = picked.flatMap((reason) => (reason.reason ? [reason.reason] : []));
      const kinds = picked.flatMap((reason) => (reason.kind ? [reason.kind] : []));
      const trimmed = form.note.trim();
      api
        .submitConversationFeedback(turnId, "down", reasons[0] ?? null, { reasons, note: trimmed ? trimmed : null, flag_kinds: kinds })
        .then(() => update(turnId, { sent: true }))
        .catch(() => notify.problem(i18n._({ id: "Couldn't save feedback - try again.", message: "Couldn't save feedback - try again." })));
    },
  };
}
