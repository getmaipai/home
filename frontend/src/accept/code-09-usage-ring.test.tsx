// CODE-09 usage ring: the one context ring also shows how much of the person's storage cap their coding workspaces hold, from the chat workspace controls.
import { afterEach, beforeEach, describe, expect, test, mock } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ChatWorkspaceControls } from "@/shell/ChatWorkspaceControls";
import { ContextRing } from "@/apps/code/ContextRing";
import { setChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";

const GB = 1024 * 1024 * 1024;
const session = { id: "session-a", title: "Workspace title", repo: { kind: "hub_folder" as const, path: "demo", base_branch: "main", work_branch: "work" }, mode: "ask" as const, tier: "standard" as const, state: "idle" as const, changes: { files: 0, additions: 0, deletions: 0 }, last_activity_at: "2026-12-22T00:00:00Z" };
const original = { view: codeApi.view, tiers: codeApi.tiers, context: codeApi.context, readiness: codeApi.readiness, storage: codeApi.storage };
let storage: () => Promise<{ held_bytes: number; cap_bytes: number }>;
beforeEach(() => {
  codeApi.view = mock(async () => ({ session, coding_notice: null, waiting: null, requests: [], queued_messages: [], queued: [] })) as never;
  codeApi.tiers = mock(async () => ({ tiers: ["standard"], last: "standard" })) as never;
  codeApi.context = mock(async () => ({ used_tokens: 1200, window_tokens: 32000, source: "engine" })) as never;
  codeApi.readiness = mock(async () => ({ ready: true, line: null, can_fix: false })) as never;
  storage = async () => ({ held_bytes: 6 * GB, cap_bytes: 20 * GB });
  codeApi.storage = mock(() => storage()) as never;
  act(() => setChatWorkspace("session-a"));
});
afterEach(() => { cleanup(); act(() => setChatWorkspace(null)); Object.assign(codeApi, original); });

const open = async (v: ReturnType<typeof render>) => { const mode = await v.findByRole("button", { name: "Mode" }); await act(async () => { fireEvent.pointerDown(mode, { button: 0, ctrlKey: false, pointerId: 1 }); fireEvent.click(mode); }); await v.findByText("Level"); };
const ring = (held: number, cap = 20 * GB) => render(<ContextRing storage={{ held_bytes: held, cap_bytes: cap }} />);

describe("usage ring", () => {
  test("storage reads as a percent of the cap with the figures as its words", () => {
    const v = ring(6 * GB);
    expect(v.container.textContent).toContain("30%");
    expect(v.getByRole("progressbar", { name: "6 GB of 20 GB storage used" }).getAttribute("aria-valuenow")).toBe("30");
  });
  test("nothing held reads 0% and a little reads under one percent", () => {
    expect(ring(0).container.textContent).toContain("0%");
    cleanup();
    expect(ring(1024 * 1024).container.textContent).toContain("<1%");
  });
  test("over the cap the ring is full and says so", () => {
    const v = ring(22 * GB);
    expect(v.container.textContent).toContain("Over the cap");
    expect(v.getByRole("progressbar", { name: "22 GB of 20 GB storage used" }).getAttribute("aria-valuenow")).toBe("100");
  });
  test("the context ring and the storage ring are one component, in one place, in the workspace mode menu", async () => {
    const compact = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ChatWorkspaceControls part="actions" /></QueryClientProvider>);
    await open(compact);
    await waitFor(() => expect(document.querySelector('[data-slot="code-context"]')?.getAttribute("title")).toBe("1.2K of 32K tokens used"));
    await waitFor(() => expect(document.querySelector('[data-slot="code-storage"]')?.getAttribute("title")).toBe("6 GB of 20 GB storage used"));
    expect(document.querySelectorAll('[data-slot="code-storage"]').length).toBe(1);
    expect(document.querySelector('[data-slot="code-storage"]')?.textContent).toBe("30%");
    expect(document.querySelector('[data-slot="code-storage"]')?.parentElement?.textContent).toBe("Storage30%");
    expect(document.querySelector('[data-slot="code-context"]')?.textContent).toBe("4%");
  });
  test("when the storage figure cannot be read (a minor, or an error) no storage ring shows and the context ring stays", async () => {
    storage = async () => { throw new Error("403"); };
    const compact = render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ChatWorkspaceControls part="actions" /></QueryClientProvider>);
    await open(compact);
    await waitFor(() => expect(document.querySelector('[data-slot="code-context"]')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('[data-slot="code-storage"]')).toBeNull();
  });
});

describe("usage ring in the Changes tab", () => {
  test("the Changes tab shows a Storage block with the same ring when the figure is given, and none without it", async () => {
    const { ChangesTab } = await import("@/apps/code/SessionTabs");
    const props = { session: session as never, context: undefined, activity: { steps: [], files: [], changes: null } as never, onUndo: () => {}, onPush: () => {}, onPullRequest: () => {}, busy: false };
    const wrap = (node: React.ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>;
    const withStorage = render(wrap(<ChangesTab {...props} storage={{ held_bytes: 18 * GB, cap_bytes: 20 * GB }} />));
    expect(withStorage.container.querySelector('[data-slot="code-storage-block"] [data-slot="code-storage"]')?.getAttribute("title")).toBe("18 GB of 20 GB storage used");
    cleanup();
    // Plenty of room left: the block is filler, so it stays out of the pane.
    expect(render(wrap(<ChangesTab {...props} storage={{ held_bytes: 6 * GB, cap_bytes: 20 * GB }} />)).container.querySelector('[data-slot="code-storage-block"]')).toBeNull();
    cleanup();
    expect(render(wrap(<ChangesTab {...props} />)).container.querySelector('[data-slot="code-storage-block"]')).toBeNull();
  });
});
