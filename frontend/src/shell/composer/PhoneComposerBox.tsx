import type { ComponentProps } from "react";
import { ComposerExtraControls } from "@/apps/chat/chatThreadSlots";
import { ComposerAgentPicker } from "@/shell/composer/ComposerPicker";

/** PH3: a phone's composer is one rounded box (plus, the text, then round mic, voice and send). The worker picker has no label in the box: it stays mounted out of sight so a
 * slash command (/mode, /model) or the meta row's worker name can open its bottom sheet. The reply-language chip and the translate control stay off the phone box. */
export function PhoneComposerTrailing({ picker }: { picker: ComponentProps<typeof ComposerAgentPicker> }) {
  return (
    <>
      <span className="sr-only"><ComposerAgentPicker {...picker} /></span>
      <ComposerExtraControls phone />
    </>
  );
}
