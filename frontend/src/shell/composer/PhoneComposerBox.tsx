import type { ComponentProps } from "react";
import { ComposerExtraControls } from "@/apps/chat/chatThreadSlots";
import { ComposerAgentPicker } from "@/shell/composer/ComposerPicker";

/** PH3: a phone's composer is one rounded box (plus, the text, then round mic, voice and send). With a session open the worker picker has no label in the box: it stays mounted out of sight so a
 * slash command (/mode, /model) or the meta row's worker name can open its bottom sheet. The reply-language chip and the translate control stay off the phone box. */
export function PhoneComposerTrailing({ picker, sessionOpen }: { picker: ComponentProps<typeof ComposerAgentPicker>; sessionOpen: boolean }) {
  // Before a session exists (the New screen) there is no meta row, so the picker chip is the one way to choose the worker and the mode.
  return (
    <>
      {sessionOpen ? <span className="sr-only"><ComposerAgentPicker {...picker} /></span> : <ComposerAgentPicker {...picker} />}
      <ComposerExtraControls phone />
    </>
  );
}
