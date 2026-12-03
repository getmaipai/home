import { i18n } from "@lingui/core";
import type { ReactNode } from "react";
import { Button } from "@maipai/ui/src/ui/button";

export function DraftControls({ busy, undoAvailable, disabled, onWrite, onSurprise, onUndo, children, buttons = true, noteTestId = "draft-note" }: {
  busy: boolean;
  undoAvailable: boolean;
  disabled: boolean;
  onWrite: () => void;
  onSurprise: () => void;
  onUndo: () => void;
  children?: ReactNode;
  buttons?: boolean;
  noteTestId?: string;
}) {
  return <>
    {buttons ? <div className="flex flex-wrap items-center gap-1">
      <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={onWrite}>{busy ? i18n._({ id: "Writing…", message: "Writing…" }) : i18n._({ id: "Write it for me", message: "Write it for me" })}</Button>
      <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={onSurprise}>{i18n._({ id: "Surprise me", message: "Surprise me" })}</Button>
      {children}
    </div> : null}
    {undoAvailable ? <p className="text-muted-foreground text-supporting flex flex-wrap items-center gap-2" role="status" data-testid={noteTestId}>
      {i18n._({ id: "Written for you. Edit anything, then press Make.", message: "Written for you. Edit anything, then press Make." })}
      <Button type="button" variant="ghost" size="sm" onClick={onUndo}>{i18n._({ id: "Undo", message: "Undo" })}</Button>
    </p> : null}
  </>;
}
