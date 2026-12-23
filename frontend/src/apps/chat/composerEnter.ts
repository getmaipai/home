// CHAT-08: what the Return key does in the chat composer. The one decision lives here; the kit's field takes it as `submitMode`.
export type EnterSetting = "auto" | "on" | "off";

export type EnterInput = { isTouch: boolean; setting: EnterSetting; shift: boolean; ctrlOrMeta: boolean; isComposing: boolean };

/** Plain Enter sends on a computer and adds a line on a touch device; `on` and `off` override either default.
 * Ctrl or Cmd+Enter always sends, Shift+Enter never does, and an input method still composing never sends. */
export function decideEnter({ isTouch, setting, shift, ctrlOrMeta, isComposing }: EnterInput): "send" | "newline" {
  if (isComposing || shift) return "newline";
  if (ctrlOrMeta) return "send";
  return enterSends({ isTouch, setting }) ? "send" : "newline";
}

function enterSends({ isTouch, setting }: { isTouch: boolean; setting: EnterSetting }): boolean {
  return setting === "on" || (setting === "auto" && !isTouch);
}

/** The assistant-ui `submitMode` that matches `decideEnter` for a plain Enter press (it already skips composing text and Shift). */
export function enterSubmitMode(args: { isTouch: boolean; setting: EnterSetting }): "enter" | "ctrlEnter" {
  return enterSends(args) ? "enter" : "ctrlEnter";
}
