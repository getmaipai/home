// Pass 3 (pane): the Changes tab leads with the changed files as a list with +/- counts; the diff of the chosen file opens under its row.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { ChangesTab } from "./SessionTabs";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const diff = ["diff --git a/src/a.ts b/src/a.ts", "@@ -1,2 +1,2 @@", "-old a", "+new a", " same", "diff --git a/src/b.ts b/src/b.ts", "@@ -1,1 +1,1 @@", "-old b", "+new b"].join("\n");
const session = { id: "csess-1", title: "t", mode: "ask", state: "idle", repo: { kind: "github", full_name: "o/r", base_branch: "main", work_branch: "w" }, changes: { files: 2, additions: 5, deletions: 3 }, last_activity_at: "2026-12-25T00:00:00Z" } as never;

describe("Changes tab", () => {
  test("lists each file with its counts and opens the first diff and then one at a time", async () => {
    globalThis.fetch = (() => Promise.resolve(Response.json({ available: true, files: [{ path: "src/a.ts", additions: 4, deletions: 2, binary: false }, { path: "src/b.ts", additions: 1, deletions: 1, binary: false }], diff, truncated: false }))) as never;
    const view = renderWithQueryClient(<ChangesTab session={session} context={undefined} activity={{ files: [] } as never} busy={false} onUndo={() => {}} onPush={() => {}} onPullRequest={() => {}} />);
    const rowA = await view.findByRole("button", { name: /src\/a\.ts/ });
    expect(rowA.textContent).toContain("+4");
    expect(rowA.textContent).toContain("-2");
    expect(view.getByRole("button", { name: /src\/b\.ts/ }).textContent).toContain("+1");
    expect(rowA.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("new a")).toBeTruthy();
    // A long line folds inside the narrow pane instead of scrolling sideways.
    expect(document.querySelector('[data-slot="code-diff"] [data-wrap]')).not.toBeNull();
    expect(view.queryByText("new b")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: /src\/b\.ts/ }));
    await waitFor(() => expect(view.getByText("new b")).toBeTruthy());
    expect(view.queryByText("new a")).toBeNull();
  });

  test("says '1 file changed' for one file and hides Context and Storage while there is nothing to act on", async () => {
    globalThis.fetch = (() => Promise.resolve(Response.json({ available: false, files: [], diff: "", truncated: false }))) as never;
    const one = { ...(session as object), changes: { files: 1, additions: 3, deletions: 1 } } as never;
    const view = renderWithQueryClient(<ChangesTab session={one} context={{ used_tokens: 500, window_tokens: 100_000, source: "engine" }} storage={{ used_bytes: 10, cap_bytes: 1_000_000 } as never} activity={{ files: ["a.ts"] } as never} busy={false} onUndo={() => {}} onPush={() => {}} onPullRequest={() => {}} />);
    expect(await view.findByText("1 file changed, +3 -1")).toBeTruthy();
    expect(view.queryByText("Context")).toBeNull();
    expect(view.queryByText("Storage")).toBeNull();
  });
});
