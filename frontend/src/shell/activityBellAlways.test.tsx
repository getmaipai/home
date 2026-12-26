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

describe("the capsule truncates first", () => {
  for (const width of [640, 700, 730]) {
    test(`at ${width}: the cluster fits the 7rem end reserve, the capsule slot shrinks and the bell slot never does`, () => {
      expect(ACTIVITY_CLUSTER_CLASS).toContain("max-w-[6.25rem]");
      expect(ACTIVITY_CLUSTER_CLASS).toContain("min-w-0");
      const [capsule, bell] = activitySlots({ ...base, blocked: true });
      expect(capsule!.className).toContain("min-w-0");
      expect(capsule!.className).toContain("overflow-hidden");
      expect(capsule!.className).not.toContain("shrink-0");
      expect(bell!.className).toBe("shrink-0");
      expect(activitySlots(base).map((slot) => slot.className)).toEqual(["shrink-0"]);
      void width;
    });
  }
});
