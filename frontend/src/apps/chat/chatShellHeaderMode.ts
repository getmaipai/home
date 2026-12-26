// COMPACT-01 and PRESENCE-01: what the shell's own top bar holds on the chat page. With the companion header the conversation draws its one top row
// itself, and so does every non-phone width: the shell adds nothing (a second "Chat" title bar over it was the two-row regression at 640 to 719, the kit's phone tier without a phone layout).
export type ChatShellHeaderMode = "conversation" | "none";

export function chatShellHeaderMode({ phoneLayout, phoneTier, companionShells }: { phoneLayout: boolean; phoneTier: boolean; companionShells: boolean }): ChatShellHeaderMode {
  void phoneTier; // 640 to 719 is the kit's phone tier but not a phone layout: it gets the same one row as 720 and up, no shell title bar.
  return !companionShells && phoneLayout ? "conversation" : "none";
}
