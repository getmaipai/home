import { formatDateTime } from "@/lib/format";
// MAIL-CARD-01: what the email card's buttons do. Each sends an ordinary chat message naming that exact message, so the
// hub's existing approvals handle every write; "View in Home" shows the text to its owner, outside the model.
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { i18n } from "@lingui/core";
import { request } from "@/lib/api";

/** Sender-written text, made safe to quote inside the person's own message: one line, no quote marks, bounded. */
/** The chat message for one button. It becomes the person's own words, which grant what they name, so it carries only the
 * message's id and a plain address: never the sender's subject or display name. Undefined for an unknown action. */
export function emailActionLine(action: string, props: Record<string, unknown>): string | undefined {
  const id = /^m\d{1,6}$/.test(String(props.messageId)) ? String(props.messageId) : "";
  const address = String(props.senderAddress ?? "");
  const values = {
    id,
    address: /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}$/.test(address) ? address : i18n._({ id: "that sender", message: "that sender" }),
    date: formatDateTime(String(props.date)),
  };
  const which = i18n._({ id: "the email {id} from {address} sent {date}", message: "the email {id} from {address} sent {date}", values });
  switch (action) {
    case "reply": return i18n._({ id: "Draft a reply to {which}.", message: "Draft a reply to {which}.", values: { which } });
    case "archive": return i18n._({ id: "Archive {which}.", message: "Archive {which}.", values: { which } });
    case "vip": return i18n._({ id: "Add the sender of {which} to my VIP senders.", message: "Add the sender of {which} to my VIP senders.", values: { which } });
    case "add_contact": return i18n._({ id: "Add the sender of {which} to my contacts.", message: "Add the sender of {which} to my contacts.", values: { which } });
    case "unsubscribe": return i18n._({ id: "Unsubscribe me from the list that sent {which}.", message: "Unsubscribe me from the list that sent {which}.", values: { which } });
    default: return undefined;
  }
}

type View = { state: "loading" } | { state: "text"; text: string; truncated: boolean } | { state: "error" };

/** The handlers for one card, and the dialog that shows its text. */
export function useEmailCard(props: Record<string, unknown> | undefined, send: (line: string) => void) {
  const [view, setView] = useState<View | null>(null);
  const handlers = {
    onView: (messageId: string, accountId: string) => {
      setView({ state: "loading" });
      request<{ text: string; truncated: boolean }>(`/api/accounts/${encodeURIComponent(accountId)}/mail-message?message_id=${encodeURIComponent(messageId)}`)
        .then((page) => setView((open) => open && { state: "text", ...page }))
        .catch(() => setView((open) => open && { state: "error" }));
    },
    onAction: (_messageId: string, action: string) => {
      const line = props && emailActionLine(action, props);
      if (line) send(line);
    },
  };
  const dialog = view === null || !props ? null : (
    <Dialog open onOpenChange={(open) => { if (!open) setView(null); }}>
      <DialogContent variant="flow" size="xl" scroll="viewport">
        <DialogHeader>
          <DialogTitle>{String(props.subject ?? "")}</DialogTitle>
          <DialogDescription>{String(props.senderAddress ?? "")}</DialogDescription>
        </DialogHeader>
        {view.state === "loading" ? <p>{i18n._({ id: "Loading the message...", message: "Loading the message..." })}</p> : null}
        {view.state === "error" ? <p role="alert">{i18n._({ id: "Home could not open this message just now. Try again in a minute.", message: "Home could not open this message just now. Try again in a minute." })}</p> : null}
        {view.state === "text" ? <p className="whitespace-pre-wrap break-words">{view.text}</p> : null}
        {view.state === "text" && view.truncated ? <p>{i18n._({ id: "Only the start of this message is shown.", message: "Only the start of this message is shown." })}</p> : null}
      </DialogContent>
    </Dialog>
  );
  return { handlers, dialog };
}
