import { expect, test } from "bun:test";
import { chatShellHeaderMode } from "@/apps/chat/chatShellHeaderMode";

test("with the companion header the chat draws one top row at every width, never a second shell title bar (690 to 730 included)", () => {
  // 690 to 719 is the kit's phone tier but not a phone layout: the shell must not add its "Chat" title bar over the conversation's own header.
  expect(chatShellHeaderMode({ phoneLayout: false, phoneTier: true, companionShells: true })).toBe("none");
  expect(chatShellHeaderMode({ phoneLayout: false, phoneTier: false, companionShells: true })).toBe("none");
  expect(chatShellHeaderMode({ phoneLayout: true, phoneTier: true, companionShells: true })).toBe("none");
});

test("without the companion header: the phone keeps its bar, and 640 to 719 gets one row too (no title bar)", () => {
  expect(chatShellHeaderMode({ phoneLayout: true, phoneTier: true, companionShells: false })).toBe("conversation");
  expect(chatShellHeaderMode({ phoneLayout: false, phoneTier: true, companionShells: false })).toBe("none");
  expect(chatShellHeaderMode({ phoneLayout: false, phoneTier: false, companionShells: false })).toBe("none");
});
