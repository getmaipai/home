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

import { chatShellFrame } from "@/apps/chat/chatShellHeaderMode";

test("on the chat page at 690, 700 and 730 the shell frame adds no title bar and keeps the bell; only a phone layout hides it", () => {
  // The kit's phone tier is under 720, the phone layout under 640: 690 and 700 are tier "phone" but not a phone layout.
  for (const width of [690, 700, 730]) {
    const frame = chatShellFrame({ onChatPage: true, phoneLayout: false, phoneTier: width < 720 });
    expect(frame.titleBar).toBe(false);
    expect(frame.bell).toBe(true);
    expect(frame.bottomBar).toBe(false);
  }
  const phone = chatShellFrame({ onChatPage: true, phoneLayout: true, phoneTier: true });
  expect(phone).toEqual({ titleBar: true, bell: false, bottomBar: false });
  // Off the chat page nothing changes: the phone tier keeps its bottom bar, the title bar and the bell.
  expect(chatShellFrame({ onChatPage: false, phoneLayout: false, phoneTier: true })).toEqual({ titleBar: true, bell: true, bottomBar: true });
  expect(chatShellFrame({ onChatPage: false, phoneLayout: false, phoneTier: false })).toEqual({ titleBar: true, bell: true, bottomBar: false });
});
