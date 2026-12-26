// COMPACT-01 and PRESENCE-01: what the shell's own top bar holds on the chat page. With the companion header the conversation draws its one top row
// itself, and so does every non-phone width: the shell adds nothing (a second "Chat" title bar over it was the two-row regression at 640 to 719, the kit's phone tier without a phone layout).
export type ChatShellHeaderMode = "conversation" | "none";

export function chatShellHeaderMode({ phoneLayout, phoneTier, companionShells }: { phoneLayout: boolean; phoneTier: boolean; companionShells: boolean }): ChatShellHeaderMode {
  void phoneTier; // 640 to 719 is the kit's phone tier but not a phone layout: it gets the same one row as 720 and up, no shell title bar.
  return !companionShells && phoneLayout ? "conversation" : "none";
}

/** What the app shell draws around the chat page. The kit's phone tier (under 720) is wider than the phone layout (under 640): 640 to 719 is a tier
 * with the icon rail and no phone bars, so the chat page there follows the wide rule (no title bar, the bell on) and only the phone layout hides the bell. */
export function chatShellFrame({ onChatPage, phoneLayout, phoneTier }: { onChatPage: boolean; phoneLayout: boolean; phoneTier: boolean }): { titleBar: boolean; bell: boolean; bottomBar: boolean } {
  return { titleBar: !(onChatPage && !phoneLayout), bell: !(onChatPage && phoneLayout), bottomBar: phoneTier && !onChatPage };
}
