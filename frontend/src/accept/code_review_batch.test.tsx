// T3-01: several diff comments collect in the Changes tab and go to the agent as ONE message.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import { ChangesTab } from "@/apps/code/SessionTabs";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const diff = "diff --git a/src/a.ts b/src/a.ts\n@@ -10,1 +10,3 @@\n const keep = 1;\n+const one = 1;\n+const two = 2;\n";
const session = { id: "csess-batch", title: "t", mode: "ask", state: "idle", repo: { kind: "hub_folder", path: "d", base_branch: "main", work_branch: "w" }, changes: { files: 1, additions: 2, deletions: 0 }, last_activity_at: "2026-12-25T00:00:00Z" } as never;

describe("Changes tab: a review of several comments", () => {
  test("comments wait, then one Send posts them all in order", async () => {
    const sent: string[] = [];
    globalThis.fetch = mock((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") { sent.push(String(init.body)); return Promise.resolve(Response.json({ turn_id: "t1" })); }
      return Promise.resolve(Response.json({ available: true, files: [{ path: "src/a.ts", additions: 2, deletions: 0, binary: false }], diff, truncated: false }));
    }) as unknown as typeof fetch;
    renderWithQueryClient(<ChangesTab session={session} context={undefined} activity={{ files: [] } as never} busy={false} onUndo={() => {}} onPush={() => {}} onPullRequest={() => {}} />);
    const body = within(document.body);
    for (const [line, words] of [[11, "first"], [12, "second"]] as const) {
      fireEvent.click(await body.findByRole("button", { name: `Comment on line ${line}` }));
      fireEvent.change(await body.findByRole("textbox"), { target: { value: words } });
      fireEvent.click(body.getByRole("button", { name: "Add to review" }));
      await waitFor(() => expect(body.queryByRole("textbox")).toBeNull());
    }
    expect(sent.length).toBe(0);
    fireEvent.click(body.getByRole("button", { name: "Send 2 comments" }));
    await waitFor(() => expect(sent.length).toBe(1));
    expect(JSON.parse(sent[0]!)).toEqual({ text: "Comment on src/a.ts, line 11:\nfirst\n\nComment on src/a.ts, line 12:\nsecond" });
    await waitFor(() => expect(body.queryByRole("button", { name: "Send 2 comments" })).toBeNull());
  });
});
