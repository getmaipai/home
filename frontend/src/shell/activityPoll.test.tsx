import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { ACTIVE_ACTIVITY_POLL_MS, useActivity, waitingApprovalCount } from "@/shell/activity";
import type { ActivityItemView, ActivityListView } from "@/lib/api";

afterEach(cleanup);

const item = (state: ActivityItemView["state"]): ActivityItemView => ({ id: "video:v1", source: "video", state, title: "A clip", line: null, percent: 5, typicalMinutes: null, href: null, at: new Date().toISOString() });

function Probe({ read }: { read: () => Promise<ActivityListView> }) {
  useActivity(true, read);
  return null;
}

describe("useActivity polling (STATUS-CARD-ONE-01)", () => {
  test("counts only chat approval rows", () => {
    expect(waitingApprovalCount([
      { ...item("waiting"), id: "ask", kind: "chat_ask", source: "job" },
      { ...item("waiting"), id: "video", kind: "video", source: "video" },
      { ...item("done"), id: "finished-ask", kind: "chat_ask", source: "job" },
    ])).toBe(1);
  });

  test("while a clip is being made the list is read again within a few seconds, so the toast, bell and Activity page match the Create page", async () => {
    let reads = 0;
    renderWithQueryClient(<Probe read={async () => { reads += 1; return { items: [item("making")], seenAt: null, dot: "running" }; }} />);
    await waitFor(() => expect(reads).toBeGreaterThanOrEqual(2), { timeout: ACTIVE_ACTIVITY_POLL_MS + 3000 });
  });
});
