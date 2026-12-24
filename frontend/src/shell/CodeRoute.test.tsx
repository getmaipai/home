// Rule 12 step 11: with household coding.legacy_redirect on (the default), old Code links land in chat with a one-time notice and Code leaves every nav surface; off keeps today's Code.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes, useLocation } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { CodeMovedNotice, CodeRoute } from "@/shell/CodeRoute";
import { notify } from "@/lib/notify";

let setting: unknown;
let conversations: Record<string, string>;
let baseFetch: typeof fetch;
const calls: string[] = [];
let notices: string[] = [];
const realInfo = notify.info;

function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; }

function open(path: string) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <CodeMovedNotice />
        <RouterRoutes>
          <Route path="/apps/code/*" element={<CodeRoute legacy={<p>Old Code screen</p>} />} />
          <Route path="/chat" element={<Where />} />
        </RouterRoutes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  notices = [];
  (notify as { info: unknown }).info = (line: string) => { notices.push(line); return 0; };
  setting = true; conversations = { "csess-abc1": "cv1" }; calls.length = 0; sessionStorage.clear();
  baseFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push(url);
    if (url.includes("/api/settings?scope=household")) return Promise.resolve(Response.json(setting === undefined ? {} : [{ key: "coding.legacy_redirect", value: setting, source: "default" }]));
    const m = /\/api\/code\/sessions\/([^/?]+)\/conversation/.exec(url);
    if (m) return conversations[m[1]!] ? Promise.resolve(Response.json({ conversation_id: conversations[m[1]!] })) : Promise.resolve(Response.json({ error: "not found" }, { status: 404 }));
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
});
afterEach(() => {
  (notify as { info: unknown }).info = realInfo; cleanup(); globalThis.fetch = baseFetch; });

const where = (view: ReturnType<typeof open>) => view.findByTestId("where");

describe("redirect on", () => {
  test("the list goes to chat with the Code filter and shows the moved notice", async () => {
    const view = open("/apps/code");
    expect((await where(view)).textContent).toBe("/chat?kind=workspace");
    await waitFor(() => expect(notices).toEqual(["Code now lives in chat. Your sessions are in the Code filter."]));
  });
  test("a session goes to its chat", async () => {
    const view = open("/apps/code/csess-abc1");
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1");
  });
  test("an adult owner's old session link redirects to its chat and the moved notice shows exactly once", async () => {
    const view = open("/apps/code/csess-abc1");
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1");
    await waitFor(() => expect(notices).toEqual(["Code now lives in chat. Your sessions are in the Code filter."]));
  });
  test("a refused session (the same 404 a demoted owner gets) lands on the Code filter, never on a chat id", async () => {
    const view = open("/apps/code/csess-refused");
    expect((await where(view)).textContent).toBe("/chat?kind=workspace");
  });
  test("the Terminal and Notes tab links open that tab", async () => {
    expect((await where(open("/apps/code/csess-abc1?tab=terminal"))).textContent).toBe("/chat?conversation=cv1&tab=code-terminal");
    cleanup();
    expect((await where(open("/apps/code/csess-abc1/notes"))).textContent).toBe("/chat?conversation=cv1&tab=code-notes");
  });
  test("an unknown session falls to the Code filter with the notice", async () => {
    const view = open("/apps/code/csess-gone");
    expect((await where(view)).textContent).toBe("/chat?kind=workspace");
    await waitFor(() => expect(notices.length).toBe(1));
  });
  test("the new-session link from a chat keeps the Code screen", async () => {
    const view = open("/apps/code?conversation=cv1");
    expect(await view.findByText("Old Code screen")).toBeTruthy();
  });
  test("the notice shows once per tab", async () => {
    const view = open("/apps/code");
    await where(view);
    await waitFor(() => expect(notices.length).toBe(1));
    cleanup();
    const again = open("/apps/code");
    await where(again);
    expect(notices.length).toBe(1);
  });
});

describe("redirect off or unknown", () => {
  test("off keeps the Code screen and shows no notice", async () => {
    setting = false;
    const view = open("/apps/code/csess-abc1");
    expect(await view.findByText("Old Code screen")).toBeTruthy();
    expect(notices.length).toBe(0);
  });
  test("an empty {} reply counts as the default (on) and never throws", async () => {
    setting = undefined;
    const view = open("/apps/code");
    expect((await where(view)).textContent).toBe("/chat?kind=workspace");
  });
  test("a failed read counts as the default (on)", async () => {
    globalThis.fetch = (() => Promise.resolve(new Response("nope", { status: 500 }))) as unknown as typeof fetch;
    const view = open("/apps/code");
    await waitFor(() => expect(view.queryByText("Old Code screen")).toBeNull());
    expect((await where(view)).textContent).toBe("/chat?kind=workspace");
  });
});
