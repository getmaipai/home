import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivityPopover } from "@maipai/ui/src/elements/activity-popover";
import { ACTIVITY_CLUSTER_CLASS, activitySlots, activityTriggers } from "./ActivityBell";
import { chatShellFrame } from "@/apps/chat/chatShellHeaderMode";

const base = { items: [], trigger: "capsule" as const, blockedLabel: "Paused", onOpen: () => undefined, emptyLabel: "Nothing is running." };
const render = (props: typeof base & { blocked?: boolean }) => renderToStaticMarkup(<>{activityTriggers(props).map((p, i) => <ActivityPopover key={i} {...p} />)}</>);

describe("the bell is always on a chat page", () => {
  for (const width of [640, 700, 730, 1100]) {
    test(`at ${width}: the shell draws the bell, and the Paused capsule never replaces it`, () => {
      expect(chatShellFrame({ onChatPage: true, phoneLayout: width < 640, phoneTier: width < 720 }).bell).toBe(true);
      const idle = render(base);
      expect(idle).toContain('data-slot="activity-bell"');
      expect(idle).not.toContain('data-slot="activity-capsule"');
      const paused = render({ ...base, blocked: true });
      expect(paused).toContain('data-slot="activity-capsule"');
      expect(paused).toContain('data-slot="activity-bell"');
      expect(paused.indexOf("activity-capsule")).toBeLessThan(paused.indexOf("activity-bell"));
    });
  }
  test("a running job keeps the bell beside its capsule too", () => {
    const out = activityTriggers({ ...base, trigger: "capsule" as "capsule" | "bell", items: [{ id: "r", state: "running", title: "Clip", kind: "video" }] as never });
    expect(out.map((p) => p.trigger)).toEqual(["capsule", "bell"]);
  });
});

describe("the capsule never shows a cut word", () => {
  for (const width of [640, 700, 730]) {
    test(`at ${width}: beside the bell the capsule is the dot only (label kept for screen readers), never a clipped word`, () => {
      expect(ACTIVITY_CLUSTER_CLASS).toContain("max-w-[6.25rem]");
      const [capsule, bell] = activitySlots({ ...base, blocked: true });
      // The slot never clips: no overflow-hidden, no shrinking text. The label goes sr-only, the dot stays.
      expect(capsule!.className).not.toContain("overflow-hidden");
      expect(capsule!.className).toContain("shrink-0");
      expect(capsule!.className).toContain("sr-only");
      expect(bell!.className).toBe("shrink-0");
      expect(activitySlots(base).map((slot) => slot.className)).toEqual(["shrink-0"]);
      // The kit's own accessible name still says what the dot means.
      const markup = renderToStaticMarkup(<ActivityPopover {...capsule!.props} />);
      expect(markup).toContain('aria-label="Activity, Paused"');
      expect(markup).toContain('data-slot="activity-blocked-dot"');
      void width;
    });
  }
  test("the dot-only rule reaches the label span and the +N count, and leaves the dot and the progress ring alone", () => {
    const [capsule] = activitySlots({ ...base, blocked: true });
    expect(capsule!.className).toContain("[&_[data-slot=activity-capsule]>span:not([data-slot=activity-blocked-dot])]:sr-only");
  });
});
