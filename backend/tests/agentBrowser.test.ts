// SC9: the agent's browser holds changing steps for the person, hands secret fields over, and is kept from runs nobody watches.
import { afterEach, expect, test } from "bun:test";
import { __resetBrowserToolForTests, browserToolsFor, runBrowserTool, type BrowserToolDeps } from "@/lib/stack/browserTool";
import type { BrowserHttp } from "@/lib/stack/browserAgent";

afterEach(() => __resetBrowserToolForTests());

const sent: { method: string; path: string; body?: unknown }[] = [];
const http: BrowserHttp = async (request) => {
  sent.push(request);
  if (request.path.endsWith("/act")) return { status: 409, body: { error: "That is a password, one-time-code or card field. Stop here. Do not retry. Tell the person to press Take over in the Browser page and fill it in." } };
  return { status: 200, body: {} };
};
const deps: BrowserToolDeps = { http, audit: (() => {}) as never, markTaint: () => {}, remember: () => {} };
const call = (args: Record<string, unknown>) => runBrowserTool({ actor: { id: "p1", role: "owner" }, band: "adult", conversationId: "c1", args, callId: "1", deps });

test("a session opens holding changing steps, and a password field is handed to the person", async () => {
  await call({ action: "open", url: "https://example.com/login" });
  expect((sent[0]!.body as { confirm: string }).confirm).toBe("mutating");
  const typed = await call({ action: "act", step: "type", ref: "e1", text: "x" });
  expect(JSON.stringify(typed.outcome)).toContain("take over");
});

test("a run nobody is watching is offered no browser", () => {
  expect(browserToolsFor(["mail", "browser", "calendar"], true)).toEqual(["mail", "calendar"]);
  expect(browserToolsFor(["mail", "browser"], false)).toEqual(["mail", "browser"]);
});
