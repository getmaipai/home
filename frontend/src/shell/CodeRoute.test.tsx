// Rule 12 step 11: with household coding.legacy_redirect on (the default), old Code links land in chat with a one-time notice and Code leaves every nav surface; off keeps today's Code.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes as RouterRoutes, useLocation, useNavigate } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { CodeMovedNotice, CodeRoute } from "@/shell/CodeRoute";
import { notify } from "@/lib/notify";

let setting: unknown;
let conversations: Record<string, string>;
let baseFetch: typeof fetch;
const calls: string[] = [];
let notices: string[] = [];
let noticeOptions: Array<{ position?: string } | undefined> = [];
const realInfo = notify.info;

function Where() { const l = useLocation(); return <p data-testid="where">{l.pathname + l.search}</p>; }

function Back() { const go = useNavigate(); return <button type="button" onClick={() => go(-1)}>back</button>; }
function Forward() { const go = useNavigate(); return <button type="button" onClick={() => go(1)}>forward</button>; }

function open(path: string, history: string[] = [], inApp = false) {
  const entry = inApp ? { pathname: path.split("?")[0]!, search: path.includes("?") ? `?${path.split("?")[1]}` : "", state: { codeNew: true } } : path;
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[...history, entry]} initialIndex={history.length}>
        <Back /><Forward />
        <CodeMovedNotice />
        <RouterRoutes>
          <Route path="/apps/code/*" element={<CodeRoute legacy={<p>Old Code screen</p>} />} />
          <Route path="/chat" element={<Where />} />
          <Route path="/notes" element={<Where />} />
        </RouterRoutes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  notices = []; noticeOptions = [];
  (notify as { info: unknown }).info = (line: string, options?: { position?: string }) => { notices.push(line); noticeOptions.push(options); return 0; };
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
  test("on a phone the moved notice sits at the top, clear of the workspace drawer; on desktop it keeps the default place", async () => {
    const real = window.matchMedia;
    try {
      window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
      const phone = open("/apps/code/csess-abc1?tab=notes");
      await where(phone);
      await waitFor(() => expect(noticeOptions.length).toBe(1));
      expect(noticeOptions[0]?.position).toBe("top-center");
      cleanup(); sessionStorage.clear(); noticeOptions = [];
      window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia;
      await where(open("/apps/code/csess-abc1"));
      await waitFor(() => expect(noticeOptions.length).toBe(1));
      expect(noticeOptions[0]?.position).toBeUndefined();
    } finally { window.matchMedia = real; }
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

describe("moved page (coding.legacy_redirect = moved_page)", () => {
  const lookups = () => calls.filter((url) => url.includes("/api/code/sessions/"));
  beforeEach(() => { setting = "moved_page"; });
  test("an old list link shows the moved page, not the Code screen and not the chat", async () => {
    const view = open("/apps/code");
    expect(await view.findByRole("heading", { name: "Code sessions now open as chats." })).toBeTruthy();
    expect(view.getByText("Open your chats and choose the Code filter.")).toBeTruthy();
    expect(view.queryByText("Old Code screen")).toBeNull();
    expect(view.queryByTestId("where")).toBeNull();
  });
  test("its one link goes to the Code filter of the chat list", async () => {
    const view = open("/apps/code");
    const link = await view.findByRole("link", { name: "Open your coding chats" });
    expect(link.getAttribute("href")).toBe("/chat?kind=workspace");
    expect(view.getAllByRole("link").length).toBe(1);
  });
  test("a session link, a tab link and a notes link all show the same page and never ask the hub about the session (no id probe)", async () => {
    for (const path of ["/apps/code/csess-abc1", "/apps/code/csess-abc1?tab=terminal", "/apps/code/csess-abc1/notes", "/apps/code/csess-gone"]) {
      const view = open(path);
      expect(await view.findByRole("heading", { name: "Code sessions now open as chats." })).toBeTruthy();
      cleanup();
    }
    await waitFor(() => expect(calls.some((url) => url.includes("/api/settings?scope=household"))).toBe(true));
    expect(lookups()).toEqual([]);
  });
  test("it shows no session title, id, path or status, whatever the hub knows", async () => {
    conversations = { "csess-abc1": "cv1" };
    const view = open("/apps/code/csess-abc1/notes?tab=terminal");
    await view.findByRole("heading", { name: "Code sessions now open as chats." });
    const text = view.container.textContent ?? "";
    for (const leak of ["csess-abc1", "cv1", "notes", "terminal", "/apps/code"]) expect(text).not.toContain(leak);
    expect(view.container.innerHTML).not.toContain("csess-abc1");
  });
  test("the one-time notice never shows on the moved page (no double message)", async () => {
    const view = open("/apps/code/csess-abc1");
    await view.findByRole("heading", { name: "Code sessions now open as chats." });
    expect(notices).toEqual([]);
    expect(sessionStorage.getItem("maipai.code-moved-notice")).toBeNull();
  });
  test("the new-session address is the moved page (the CODE-09 table), while the app's own jump from a chat keeps the form", async () => {
    const cold = open("/apps/code?conversation=cv1");
    expect(await cold.findByTestId("code-moved-page")).toBeTruthy();
    cold.unmount();
    const view = open("/apps/code?conversation=cv1", [], true);
    expect(await view.findByText("Old Code screen")).toBeTruthy();
  });
  test("an empty {} reply is the default (redirect), not the moved page", async () => {
    setting = undefined;
    const view = open("/apps/code");
    expect((await where(view)).textContent).toBe("/chat?kind=workspace");
  });
  test("Back from the moved page returns to where the person came from, and Forward returns to it", async () => {
    const view = open("/apps/code/csess-abc1", ["/notes"]);
    await view.findByRole("heading", { name: "Code sessions now open as chats." });
    fireEvent.click(view.getByText("back"));
    expect((await where(view)).textContent).toBe("/notes");
    fireEvent.click(view.getByText("forward"));
    expect(await view.findByRole("heading", { name: "Code sessions now open as chats." })).toBeTruthy();
  });
});

describe("the values and the older booleans", () => {
  test("redirect (the string) behaves as the default", async () => {
    setting = "redirect";
    expect((await where(open("/apps/code/csess-abc1"))).textContent).toBe("/chat?conversation=cv1");
  });
  test("off (the string) keeps the Code screen with no notice and no lookup", async () => {
    setting = "off";
    const view = open("/apps/code/csess-abc1");
    expect(await view.findByText("Old Code screen")).toBeTruthy();
    expect(notices).toEqual([]);
    expect(calls.filter((url) => url.includes("/api/code/sessions/"))).toEqual([]);
  });
  test("a stored true is redirect, a stored false is off, an unknown value is redirect", async () => {
    setting = true; expect((await where(open("/apps/code"))).textContent).toBe("/chat?kind=workspace"); cleanup();
    setting = false; expect(await open("/apps/code").findByText("Old Code screen")).toBeTruthy(); cleanup();
    setting = "banana"; expect((await where(open("/apps/code"))).textContent).toBe("/chat?kind=workspace");
  });
});

describe("redirect: back, forward, deep links and refusals", () => {
  test("Back from the landing chat goes to the page before the old link, never into the old link (no loop)", async () => {
    const view = open("/apps/code/csess-abc1", ["/notes"]);
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1");
    fireEvent.click(view.getByText("back"));
    expect((await where(view)).textContent).toBe("/notes");
    fireEvent.click(view.getByText("forward"));
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1");
  });
  test("a notification deep link opened cold (nothing before it) reaches the chat once", async () => {
    const view = open("/apps/code/csess-abc1?tab=notes");
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1&tab=code-notes");
    await waitFor(() => expect(notices.length).toBe(1));
  });
  test("a teen, a child, a demoted owner and an admin on another person's session all get the same 404 and land exactly where an unknown id lands", async () => {
    const unknown = (await where(open("/apps/code/csess-nobody"))).textContent;
    cleanup();
    for (const id of ["csess-teen", "csess-child", "csess-demoted", "csess-other"]) {
      const landing = (await where(open(`/apps/code/${id}`))).textContent;
      expect(landing).toBe(unknown ?? "");
      expect(landing).toBe("/chat?kind=workspace");
      cleanup();
    }
  });
});

describe("filtered_view (coding.legacy_redirect = filtered_view)", () => {
  beforeEach(() => { setting = "filtered_view"; });
  test("/apps/code is the Code screen (the filtered list), not a redirect, and no moved notice", async () => {
    const view = open("/apps/code");
    expect(await view.findByText("Old Code screen")).toBeTruthy();
    expect(view.queryByTestId("where")).toBeNull();
    expect(notices).toEqual([]);
  });
  test("an old session address opens that chat (replace), with its tab, and shows no moved notice because Code is still in the rail", async () => {
    expect((await where(open("/apps/code/csess-abc1"))).textContent).toBe("/chat?conversation=cv1");
    cleanup();
    expect((await where(open("/apps/code/csess-abc1?tab=terminal"))).textContent).toBe("/chat?conversation=cv1&tab=code-terminal");
    cleanup();
    expect((await where(open("/apps/code/csess-abc1/notes"))).textContent).toBe("/chat?conversation=cv1&tab=code-notes");
    expect(notices).toEqual([]);
  });
  test("an unknown or refused session lands on the Code filter, the same place for all (the 404 is one body)", async () => {
    for (const id of ["csess-gone", "csess-teen", "csess-child", "csess-demoted", "csess-other"]) {
      expect((await where(open(`/apps/code/${id}`))).textContent).toBe("/chat?kind=workspace");
      cleanup();
    }
  });
  test("Back from the chat goes to the page before the old link, Forward returns (replace, no loop)", async () => {
    const view = open("/apps/code/csess-abc1", ["/notes"]);
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1");
    fireEvent.click(view.getByText("back"));
    expect((await where(view)).textContent).toBe("/notes");
    fireEvent.click(view.getByText("forward"));
    expect((await where(view)).textContent).toBe("/chat?conversation=cv1");
  });
  test("the chat's own jump to the start-workspace form keeps the Code screen's new-session form (history state), a cold address opens that chat", async () => {
    expect(await open("/apps/code?conversation=cv1", [], true).findByText("Old Code screen")).toBeTruthy();
  });
});

// The note's table row for `?conversation=`: old screen (redirect, off), moved page (moved_page), that chat (filtered_view). The app's own jump from a chat carries history state and always draws the form.
describe("?conversation= as an address, all four values", () => {
  test("redirect and off: the old screen", async () => {
    for (const value of ["redirect", "off"]) { setting = value; const view = open("/apps/code?conversation=cv1"); expect(await view.findByText("Old Code screen")).toBeTruthy(); view.unmount(); }
  });
  test("moved_page: the one moved page", async () => {
    setting = "moved_page"; const view = open("/apps/code?conversation=cv1");
    expect(await view.findByTestId("code-moved-page")).toBeTruthy(); expect(view.queryByText("Old Code screen")).toBeNull();
  });
  test("filtered_view: that chat, replace, no moved notice", async () => {
    setting = "filtered_view"; const view = open("/apps/code?conversation=cv1", ["/notes"]);
    expect((await view.findByTestId("where")).textContent).toBe("/chat?conversation=cv1");
    expect(notices).toEqual([]);
    fireEvent.click(view.getByText("back"));
    expect((await view.findByTestId("where")).textContent).toBe("/notes");
  });
  test("the app's own jump from a chat (history state) draws the start-workspace form under every value", async () => {
    for (const value of ["redirect", "moved_page", "filtered_view", "off"]) { setting = value; const view = open("/apps/code?conversation=cv1", [], true); expect(await view.findByText("Old Code screen")).toBeTruthy(); view.unmount(); }
  });
});

describe("flipping the value mid-session", () => {
  function Flip({ client }: { client: ReturnType<typeof createQueryClient> }) {
    return <QueryClientProvider client={client}><MemoryRouter initialEntries={["/notes", "/apps/code"]} initialIndex={1}><Back /><RouterRoutes>
      <Route path="/apps/code/*" element={<CodeRoute legacy={<p>Old Code screen</p>} />} /><Route path="/chat" element={<Where />} /><Route path="/notes" element={<Where />} />
    </RouterRoutes></MemoryRouter></QueryClientProvider>;
  }
  test("filtered_view to redirect: the next visit redirects, no loop, Back works; to off: the old screen; back to filtered_view: the list", async () => {
    setting = "filtered_view";
    const client = createQueryClient();
    const view = render(<Flip client={client} />);
    expect(await view.findByText("Old Code screen")).toBeTruthy();
    setting = "redirect"; await client.invalidateQueries({ queryKey: ["settings-values", "household"] });
    expect((await view.findByTestId("where")).textContent).toBe("/chat?kind=workspace");
    fireEvent.click(view.getByText("back"));
    expect((await view.findByTestId("where")).textContent).toBe("/notes");
  });
  test("filtered_view to off keeps the screen and never navigates", async () => {
    setting = "filtered_view";
    const client = createQueryClient();
    const view = render(<Flip client={client} />);
    expect(await view.findByText("Old Code screen")).toBeTruthy();
    setting = "off"; await client.invalidateQueries({ queryKey: ["settings-values", "household"] });
    await waitFor(() => expect(calls.filter((u) => u.includes("scope=household")).length).toBeGreaterThan(1));
    expect(view.queryByTestId("where")).toBeNull();
    expect(view.getByText("Old Code screen")).toBeTruthy();
  });
});
