import type { ComponentProps } from "react";
import { createPortal } from "react-dom";
import { ComposerExtraControls } from "@/apps/chat/chatThreadSlots";
import { ComposerAgentPicker } from "@/shell/composer/ComposerPicker";

/** PH3: a phone's composer is one rounded box (plus, the text, then round mic, voice and send). With a session open the worker picker has no label in the box: it stays mounted out of sight so a
 * slash command (/mode, /model) or the meta row's worker name can open its bottom sheet. The reply-language chip and the translate control stay off the phone box. */
export function PhoneComposerTrailing({ picker, sessionOpen }: { picker: ComponentProps<typeof ComposerAgentPicker>; sessionOpen: boolean }) {
  // Before a session exists (the New screen) there is no meta row, so the picker chip is the one way to choose the worker and the mode.
  return (
    <>
      {/* The trigger is out of sight, but the menu is a fixed bottom sheet on a phone, so two things must not touch it: an sr-only wrapper (its clip-path cut the sheet away) and the sticky composer footer (its own stacking context, under the meta row and the thread). Only the trigger is hidden, and the picker is mounted on the body. */}
      {sessionOpen ? createPortal(<div className="contents [&_[data-slot=model-selector-trigger]]:sr-only"><ComposerAgentPicker {...picker} /></div>, document.body) : <ComposerAgentPicker {...picker} />}
      <ComposerExtraControls phone />
    </>
  );
}
