import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { PodcastFiltersPage } from "./PodcastFiltersPage";
import { PodcastCategoriesPage } from "./PodcastCategoriesPage";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const wrap = (node: React.ReactNode) => <ToastProvider><QueryClientProvider client={new QueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider></ToastProvider>;
const answer = (data: Record<string, unknown>) => mock(async (input: RequestInfo | URL, init?: RequestInit) => {
  const body = typeof init?.body === "string" ? JSON.parse(init.body) as { path?: string } : {};
  const url = String(input);
  const key = Object.keys(data).find((name) => url.includes(`/data/${name}`) || body.path === name);
  return new Response(JSON.stringify(key ? data[key] : []), { status: 200, headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;

test("the Filters page draws one compact toolbar of five choices and the matching episodes, with no repeated empty messages", async () => {
  globalThis.fetch = answer({
    "filter-episodes": [{ id: "e1", title: "Christmas Cupid", meta: "Fri · Show", duration_s: 4000, thumbnail: null }],
    "filter-options": { rows: [{ id: "s1", label: "Show A" }] },
    filters: [],
  });
  const view = render(wrap(<PodcastFiltersPage />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  expect(view.container.querySelectorAll('[role="combobox"]').length).toBe(5);
  expect(view.container.textContent).toContain("Christmas Cupid");
  expect(view.container.textContent).toContain("1 episode");
  expect(view.container.textContent).not.toContain("No saved filters");
  expect(view.container.querySelectorAll('[data-slot="empty-state"]').length).toBe(0);
});

test("the Categories page is a plain list and shows a count only for a category with followed shows", async () => {
  globalThis.fetch = answer({ directory: [{ id: "1", title: "Comedy", summary: "2" }, { id: "2", title: "Arts", summary: "0" }] });
  const view = render(wrap(<PodcastCategoriesPage />));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
  const text = view.container.textContent ?? "";
  expect(text).toContain("Comedy");
  expect(text).toContain("2 shows");
  expect(text).not.toContain("0 shows");
  expect(text).not.toContain("Followed");
});
