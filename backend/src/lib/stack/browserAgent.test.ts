// BROWSER-TOOL-01a tests: the fake `http` seam records every request, so nothing here touches the network.
import { describe, expect, test } from "bun:test";
import { BrowserAgentError, createBrowserAgent, isLiveVideoHost, type BrowserHttp } from "./browserAgent";

interface Recorded { method: string; path: string; body?: unknown }

/** A fake transport: records each request and answers with a canned reply (200 `{ ok: true }` by default). */
function fakeHttp(reply?: (req: { method: string; path: string; body?: unknown }) => { status: number; body: unknown }): { http: BrowserHttp; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const http: BrowserHttp = async (req) => {
    calls.push({ method: req.method, path: req.path, body: req.body });
    return reply ? reply(req) : { status: 200, body: { ok: true } };
  };
  return { http, calls };
}

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try { await run(); return "did not throw"; } catch (error) {
    return error instanceof BrowserAgentError ? `${error.code}` : `wrong error: ${String(error)}`;
  }
}

describe("isLiveVideoHost", () => {
  test("accepts the listed networks, their subdomains and the instance labels", () => {
    for (const host of ["youtube.com", "www.youtube.com", "youtu.be", "ytimg.com", "rr1---sn-a.googlevideo.com", "twitch.tv", "vimeo.com", "dai.ly", "tiktok.com", "invidious.snopyta.org", "piped.video", "pipedapi.kavin.rocks"]) {
      expect(isLiveVideoHost(host)).toBe(true);
    }
  });

  test("rejects plain hosts and lookalikes", () => {
    for (const host of ["notyoutube.com", "example.com", "https://notyoutube.com", "youtubekids.com", "kicker.com"]) {
      expect(isLiveVideoHost(host)).toBe(false);
    }
  });

  test("unparsable input refuses", () => {
    expect(isLiveVideoHost("not a url at all")).toBe(true);
    expect(isLiveVideoHost("")).toBe(true);
  });
});

describe("open", () => {
  test("another person's sign-in cannot be opened, and the Stack sees nothing", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => "p2" });
    expect(await codeOf(() => agent.open({ profile: "sage-main", allowHosts: ["example.com"] }))).toBe("not_your_sign_in");
    expect(calls.length).toBe(0);
  });

  test("an own sign-in opens with confirm all-actions and the run's caps", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => "p1", newId: () => "ba-0123456789ab" });
    await agent.open({ profile: "sage-main", allowHosts: ["example.com"] });
    expect(calls.length).toBe(1);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.path).toBe("/stack/v1/browser/sessions");
    expect(calls[0]!.body).toEqual({
      id: "ba-0123456789ab",
      driver: "agent",
      confirm: "all-actions",
      max_minutes: 5,
      max_actions: 20,
      history: false,
      profile: "sage-main",
      allow_hosts: ["example.com"],
    });
  });

  test("a signed-in session needs allow hosts before any request", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => "p1" });
    expect(await codeOf(() => agent.open({ profile: "sage-main" }))).toBe("allow_hosts_required");
    expect(calls.length).toBe(0);
  });

  test("a live video host in allowHosts is refused before any request", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => "p1" });
    expect(await codeOf(() => agent.open({ profile: "sage-main", allowHosts: ["example.com", "youtube.com"] }))).toBe("live_video_refused");
    expect(calls.length).toBe(0);
  });

  test("anonymous open sends confirm mutating and no profile", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null, newId: () => "ba-abcdef012345" });
    await agent.open();
    expect(calls[0]!.body).toEqual({ id: "ba-abcdef012345", driver: "agent", confirm: "mutating", max_minutes: 5, max_actions: 20, history: false });
  });

  test("the generated id fits the session id shape", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    const id = (calls[0]!.body as { id: string }).id;
    expect(id).toMatch(/^[a-z0-9][a-z0-9-]{5,39}$/);
  });
});

describe("goto", () => {
  test("live video urls are refused before any request", async () => {
    for (const url of ["https://www.youtube.com/watch?v=x", "https://youtu.be/x", "https://piped.video/x", "https://invidious.example.org/x", "https://rr1---sn-a.googlevideo.com/x"]) {
      const { http, calls } = fakeHttp();
      const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
      await agent.open();
      const before = calls.length;
      expect(await codeOf(() => agent.goto(url))).toBe("live_video_refused");
      expect(calls.length).toBe(before);
    }
  });

  test("non-http schemes are refused too", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    expect(await codeOf(() => agent.goto("ftp://example.com/x"))).toBe("live_video_refused");
    expect(calls.length).toBe(1);
  });
});

describe("budgets", () => {
  test("page 11 throws budget_pages without an eleventh request", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    for (let i = 0; i < 10; i += 1) await agent.goto(`https://example.com/${i}`);
    expect(calls.length).toBe(11); // open plus ten gotos
    expect(await codeOf(() => agent.goto("https://example.com/over"))).toBe("budget_pages");
    expect(calls.length).toBe(11);
  });

  test("action 21 throws budget_actions without a request", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    for (let i = 0; i < 20; i += 1) await agent.act({ action: "click", ref: `e${i}` });
    const after = calls.length;
    expect(after).toBe(21); // open plus twenty acts
    expect(await codeOf(() => agent.act({ action: "click", ref: "e99" }))).toBe("budget_actions");
    expect(calls.length).toBe(after);
  });

  test("past five minutes the next call throws budget_time and closes once", async () => {
    let clock = 1_000;
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null, now: () => clock });
    await agent.open();
    clock += 5 * 60_000 + 1;
    expect(await codeOf(() => agent.snapshot())).toBe("budget_time");
    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes.length).toBe(1);
    expect(await codeOf(() => agent.snapshot())).toBe("no_session");
  });
});

describe("reads, approvals and closing", () => {
  test("snapshot and extract return the Stack body untouched and are not counted", async () => {
    const page = { text: "untrusted_content: hello sage" };
    const { http, calls } = fakeHttp((req) => ({ status: 200, body: req.path.endsWith("/snapshot") ? page : { title: "x" } }));
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    expect(await agent.snapshot()).toEqual(page);
    expect(await agent.extract()).toEqual({ title: "x" });
    expect(agent.usage().pages).toBe(0);
    expect(agent.usage().actions).toBe(0);
  });

  test("a 202 needs_approval answer comes back as needsApproval without throwing", async () => {
    const { http } = fakeHttp(() => ({ status: 202, body: { state: "needs_approval" } }));
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    expect(await agent.act({ action: "click", ref: "e1" })).toEqual({ needsApproval: true });
  });

  test("close twice sends one DELETE, and later calls say no_session", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    await agent.close();
    await agent.close();
    expect(calls.filter((c) => c.method === "DELETE").length).toBe(1);
    expect(await codeOf(() => agent.goto("https://example.com"))).toBe("no_session");
  });

  test("calls before open say no_session", async () => {
    const { http, calls } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    expect(await codeOf(() => agent.snapshot())).toBe("no_session");
    expect(await codeOf(() => agent.act({ action: "click" }))).toBe("no_session");
    expect(calls.length).toBe(0);
  });

  test("a non-2xx Stack answer throws stack_refused with its status and sentence", async () => {
    const { http } = fakeHttp((req) => (req.method === "POST" && req.path.endsWith("/goto") ? { status: 502, body: { error: "The page would not load." } } : { status: 200, body: { ok: true } }));
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    try {
      await agent.goto("https://example.com");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(BrowserAgentError);
      const failure = error as BrowserAgentError;
      expect(failure.code).toBe("stack_refused");
      expect(failure.status).toBe(502);
      expect(failure.message).toBe("The page would not load.");
    }
  });

  test("usage reports pages, actions and elapsed time", async () => {
    let clock = 100;
    const { http } = fakeHttp();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null, now: () => clock });
    await agent.open();
    clock = 700;
    await agent.goto("https://example.com");
    await agent.act({ action: "scroll" });
    expect(agent.usage()).toEqual({ pages: 1, actions: 1, elapsedMs: 600 });
  });
});

// Request bodies must match the Stack's route schemas (stack routes/browserSessions.ts: GotoBody { address }, ActBody { action, ref, text, key, value, submit, amount }).
function strictStack(): { http: BrowserHttp; calls: Recorded[] } {
  return fakeHttp((req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const only = (keys: string[]) => Object.keys(body).every((key) => keys.includes(key));
    if (req.path.endsWith("/goto") && !(typeof body.address === "string" && only(["address"]))) return { status: 422, body: { error: "address is required" } };
    if (req.path.endsWith("/act") && !(typeof body.action === "string" && only(["action", "ref", "text", "key", "value", "submit", "amount"]))) return { status: 422, body: { error: "invalid act body" } };
    return { status: 200, body: { address: "https://example.com/", status: 200, done: true } };
  });
}

describe("request keys match the Stack", () => {
  test("goto sends { address }, not { url }", async () => {
    const { http, calls } = strictStack();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    await agent.goto("https://example.com/a");
    expect(calls.find((call) => call.path.endsWith("/goto"))!.body).toEqual({ address: "https://example.com/a" });
  });

  test("act sends key for press and value for select, text for type", async () => {
    const { http, calls } = strictStack();
    const agent = createBrowserAgent({ http, personId: "p1", profileOwner: () => null });
    await agent.open();
    await agent.act({ action: "press", text: "Enter" });
    await agent.act({ action: "select", ref: "e3", text: "Large" });
    await agent.act({ action: "type", ref: "e4", text: "hello" });
    await agent.act({ action: "click", ref: "e5" });
    const acts = calls.filter((call) => call.path.endsWith("/act")).map((call) => call.body);
    expect(acts).toEqual([{ action: "press", key: "Enter" }, { action: "select", ref: "e3", value: "Large" }, { action: "type", ref: "e4", text: "hello" }, { action: "click", ref: "e5" }]);
  });
});
