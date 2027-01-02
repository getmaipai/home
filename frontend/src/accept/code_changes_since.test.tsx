// T3-03: the Changes tab can show only what the last message changed.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { ChangesTab } from "@/apps/code/SessionTabs";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const diff = (path: string) => `diff --git a/${path} b/${path}\n@@ -1,1 +1,1 @@\n-old\n+new ${path}\n`;
const session = { id: "csess-since", title: "t", mode: "ask", state: "idle", repo: { kind: "hub_folder", path: "d", base_branch: "main", work_branch: "w" }, changes: { files: 2, additions: 2, deletions: 2 }, checkpoints: [{ id: "ck1", at: "2026-12-25T00:00:00Z", label: "After your message", files: 1 }], last_activity_at: "2026-12-25T00:00:00Z" } as never;

describe("Changes tab: since my last message", () => {
  test("switching asks the hub for the last turn only and lists just that", async () => {
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const path = String(input).includes("since=last_message") ? "b.ts" : "a.ts";
      return Promise.resolve(Response.json({ available: true, files: [{ path, additions: 1, deletions: 1, binary: false }], diff: diff(path), truncated: false }));
    }) as unknown as typeof fetch;
    renderWithQueryClient(<ChangesTab session={session} context={undefined} activity={{ files: [] } as never} busy={false} onUndo={() => {}} onPush={() => {}} onPullRequest={() => {}} />);
    const body = within(document.body);
    await body.findByRole("button", { name: /a\.ts/ });
    fireEvent.click(body.getByText("Since my last message"));
    await body.findByRole("button", { name: /b\.ts/ });
    expect(body.queryByRole("button", { name: /a\.ts/ })).toBeNull();
    await body.findByText("1 file changed");
  });
});
