// PREP-44: a question waiting on the person is never drawn as running work, and the chat that is already open gets no card for itself.
import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { useTaskFloatProps } from "@/shell/useTaskFloatProps";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

const ask = { id: "job:ask:c1", source: "job", kind: "chat_ask", state: "waiting", title: "Okay", line: "Read a story?", percent: null, typicalMinutes: null, href: "/chat?conversation=c1", at: new Date().toISOString(), companion: null };

function open(path: string) {
  globalThis.fetch = mock((input: RequestInfo | URL) => Promise.resolve(Response.json(String(input).includes("/api/activity") ? { items: [ask], dot: "none" } : []))) as unknown as typeof fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useTaskFloatProps(true), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}>{children}</MemoryRouter></QueryClientProvider> });
}

test("a waiting question shows as waiting, not running", async () => {
  const view = open("/");
  await waitFor(() => expect(view.result.current.jobs).toHaveLength(1));
  expect(view.result.current.jobs[0]!.state).toBe("waiting");
  expect(view.result.current.visible).toBe(true);
});

test("no card for the chat that is already open", async () => {
  const view = open("/chat?conversation=c1");
  await waitFor(() => expect(view.result.current.jobs).toHaveLength(1));
  expect(view.result.current.visible).toBe(false);
});
