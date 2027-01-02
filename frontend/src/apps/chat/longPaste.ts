// PASTE-01: a long paste becomes a card instead of filling the box (the kit does that when a thread sets `composerPasteCard`).
// This file reads the pasted cards back into what is sent and out of what is stored, for Chat and Code.
import type { CompleteAttachment } from "@assistant-ui/react";
import { pastedTextAttachment, readPastedText } from "@maipai/ui/src/elements/attachment.aui";

type Attached = { id: string; content?: readonly { type: string; text?: string }[] | undefined };

export const isPaste = (attachment: Attached): boolean => attachment.content?.some((part) => part.type === "text" && readPastedText(part.text ?? "").pastes.length > 0) ?? false;

/** The typed words with every paste after them: what is sent. */
export function withPastes(typed: string, attachments: readonly Attached[] | undefined): string {
  const pasted = (attachments ?? []).filter(isPaste).flatMap((a) => (a.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])));
  return [typed, ...pasted].filter(Boolean).join("\n\n");
}

/** A stored message split into its typed words and the same cards it was sent with. The ids follow the message, so a redraw keeps them. */
export function splitPastes(message: string, messageId: string): { text: string; attachments: CompleteAttachment[] } {
  const { rest, pastes } = readPastedText(message);
  return { text: rest, attachments: pastes.map(({ attachment }, n) => ({ ...attachment, id: `paste-${messageId}-${n}`, type: "document", status: { type: "complete" } })) };
}

/** Puts a message that did not go back in the box: its words, and each paste as a card. */
export function restoreToComposer(composer: { setText(text: string): void; addAttachment(attachment: ReturnType<typeof pastedTextAttachment>): Promise<void> }, message: string): void {
  const { rest, pastes } = readPastedText(message);
  composer.setText(rest);
  for (const { attachment } of pastes) void composer.addAttachment(attachment).catch(() => undefined);
}
