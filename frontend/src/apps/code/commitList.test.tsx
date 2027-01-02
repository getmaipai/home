// The commit list under Changes: read only, and one commit's changes open as a diff.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { CommitList } from "./CommitList";
import type { CodeSession } from "./codeApi";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const session = { id: "csess-abc123", last_activity_at: "2027-01-01T00:00:00Z" } as unknown as CodeSession;
const id = "a".repeat(40);

describe("the commit list", () => {
  test("lists the branch's commits and opens one", async () => {
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://x");
      if (url.pathname.endsWith("/commits")) return Promise.resolve(Response.json({ available: true, commits: [{ id, subject: "Add the garden page", author: "Willow", at: "2027-01-01T00:00:00Z" }] }));
      return Promise.resolve(Response.json({ diff: "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -0,0 +1 @@\n+tomatoes\n", truncated: false }));
    }) as unknown as typeof fetch;
    const view = renderWithQueryClient(<CommitList session={session} />);
    fireEvent.click(await view.findByRole("button", { name: /Add the garden page/ }));
    expect(await view.findByText(/tomatoes/)).toBeTruthy();
  });
});
