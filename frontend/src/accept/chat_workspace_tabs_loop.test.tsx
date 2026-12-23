// CODE-STEP5 regression: a chat attached to a workspace crashed with "Maximum update depth exceeded".
// The page hosting ChatWorkspaceTabs re-renders on every published tabs array, and the tabs component
// published a fresh array on every render, so each publish re-rendered it and published again.
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { Profiler } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatWorkspaceTabs } from "@/shell/ChatWorkspaceTabs";
import { setChatWorkspace, useChatWorkspace } from "@/shell/chatWorkspacePane";

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = String(input);
    if (path.includes("/messages/page")) return Promise.resolve(Response.json({ messages: [], has_earlier: false }));
    return Promise.resolve(Response.json({ error: "none in this test" }, { status: 404 }));
  }) as unknown as typeof fetch;
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); globalThis.fetch = realFetch; });

let tabsCommits = 0;
function Host() {
  // The shell's Routes reads the same store, so it re-renders on every published change.
  const workspace = useChatWorkspace();
  return workspace.sessionId
    ? <Profiler id="tabs" onRender={() => { tabsCommits += 1; }}><ChatWorkspaceTabs key={workspace.sessionId} sessionId={workspace.sessionId} /></Profiler>
    : null;
}

describe("chat workspace tabs", () => {
  test("a host that re-renders on each published tabs array does not loop", async () => {
    tabsCommits = 0;
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args); };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(<QueryClientProvider client={client}><Host /></QueryClientProvider>);
      act(() => setChatWorkspace("session-a", "conv-a"));
      await waitFor(() => expect(tabsCommits).toBeGreaterThan(0));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    } finally { console.error = original; }
    expect(JSON.stringify(errors)).not.toContain("Maximum update depth");
    expect(tabsCommits).toBeLessThan(10);
  });
});
