// A provider with a saved key or a sign-in that cannot answer stays in the "who answers" list with the reason; one with nothing set up stays out.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { useLiveAgents } from "./useWorkerOptions";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

async function agents(keySaved: boolean, status: number, cached?: unknown) {
  const line = "The Claude API is not turned on for you. Ask the person who manages Home to turn it on.";
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    if (path === "/api/code/accounts") return Promise.resolve(Response.json({ allowed: true, agents: [{ id: "claude_api", kind: "api_key", state: keySaved ? "ready" : "not_set_up" }] }));
    if (path === "/api/code/workers/claude-api/options") return Promise.resolve(Response.json({ error: line }, { status }));
    return Promise.resolve(Response.json({ error: "Not connected." }, { status: 403 }));
  }) as unknown as typeof fetch;
  const client = new QueryClient();
  if (cached) client.setQueryData(["code-worker-options", "claude-api"], cached, { updatedAt: 1 });
  const person = { id: "person-abc123" } as never;
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><WakeWordPersonContext.Provider value={person}>{children}</WakeWordPersonContext.Provider></QueryClientProvider>;
  const view = renderHook(() => useLiveAgents(true), { wrapper });
  await new Promise((resolve) => setTimeout(resolve, 150));
  await waitFor(() => expect(view.result.current.length).toBeGreaterThan(0));
  return view.result.current;
}

describe("a provider whose lists fail", () => {
  test("one the hub refuses but the person saved a key for is listed, with the hub's reason and nothing to pick", async () => {
    const found = (await agents(true, 403)).find((a) => a.id === "claude-api")!;
    expect([found.confirmed, found.ready, found.models.length]).toEqual([true, false, 0]);
    expect(found.note).toContain("not turned on for you");
  });
  test("a refusal replaces the lists the menu was holding from before the switch-off", async () => {
    const held = { state: "ready", line: null, models: [{ id: "m", name: "M" }], efforts: [], current: { model: "m", effort: null }, limits: null };
    const found = (await agents(true, 403, held)).find((a) => a.id === "claude-api")!;
    expect([found.ready, found.models.length]).toEqual([false, 0]);
    expect(found.note).toContain("not turned on for you");
  });
  test("a hub error is shown too", async () => {
    expect((await agents(true, 500)).find((a) => a.id === "claude-api")!.confirmed).toBe(true);
  });
  test("with nothing set up it stays out of the list", async () => {
    const list = await agents(false, 403);
    expect(list.find((a) => a.id === "claude-api")!.confirmed).toBeUndefined();
    expect(list.find((a) => a.id === "codex")!.confirmed).toBeUndefined();
  });
});
