// COMPACT-01 and PRESENCE-01: what the shell's own top bar holds on the chat page. With the companion header the conversation draws its one top row
// itself, so the shell adds nothing (a second "Chat" title bar over it was the two-row regression at 690 to 719, the kit's phone tier without a phone layout).
export type ChatShellHeaderMode = "conversation" | "title" | "none";

export function chatShellHeaderMode({ phoneLayout, phoneTier, companionShells }: { phoneLayout: boolean; phoneTier: boolean; companionShells: boolean }): ChatShellHeaderMode {
  if (companionShells) return "none";
  if (phoneLayout) return "conversation";
  return phoneTier ? "title" : "none";
}
