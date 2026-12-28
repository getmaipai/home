// P2-T10-W1: the picker's model and effort lists come from each worker's own options route, and a pick goes to its choice route. One data layer, keyed by worker id.
import { afterEach, expect, test } from "bun:test";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useLiveAgents } from "@/shell/composer/useWorkerOptions";
import { workerRoute } from "@/shell/composer/composerPick";
import { codeApi } from "./codeApi";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const options = { state: "ready", line: null, models: [{ id: "gpt-test-1", name: "GPT test one" }], efforts: [{ id: "low", name: "Low" }], current: { model: "gpt-test-1", effort: "low" }, limits: null };

function serve() {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    calls.push(`${init?.method ?? "GET"} ${path}${init?.body ? ` ${String(init.body)}` : ""}`);
    if (path.endsWith("/api/code/workers/codex/options")) return Promise.resolve(Response.json(options));
    if (path.endsWith("/choice")) return Promise.resolve(Response.json({ model: "gpt-test-1", effort: "low" }));
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as unknown as typeof fetch;
  return calls;
}

test("the Codex list in the picker is what its options route reported", async () => {
  const calls = serve();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(() => useLiveAgents(true), { wrapper });
  await waitFor(() => expect(JSON.stringify(hook.result.current.find((agent) => agent.id === "codex"))).toContain("gpt-test-1"));
  expect(calls).toContain("GET /api/code/workers/codex/options");
  expect(calls).toContain("GET /api/code/workers/claude-code/options");
});

test("a pick is sent to that worker's choice route; the local coder has none", async () => {
  const calls = serve();
  await codeApi.setWorkerChoice(workerRoute("codex")!, "csess-o", { effort: "low" });
  expect(calls).toEqual(['PUT /api/code/workers/codex/sessions/csess-o/choice {"effort":"low"}']);
  expect(workerRoute("local")).toBeNull();
});
