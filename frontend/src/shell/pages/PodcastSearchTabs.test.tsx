// SEARCH-TABS-01 / SEARCH-FOCUS-01: Search opens with the cursor in the box and has All, Shows, Episodes, Categories and Library tabs.
import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { createQueryClient } from "@maipai/ui/src/queryClient";
import { PodcastSearch } from "@/shell/pages/PodcastBrowse";

afterEach(cleanup);

test("the box has focus and the five tabs are there, All pressed", () => {
  const view = render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><PodcastSearch /></MemoryRouter></QueryClientProvider>);
  expect(document.activeElement).toBe(view.container.querySelector('input[type="search"]'));
  const tabs = [...view.container.querySelectorAll('[data-slot="podcast-search-tabs"] button')].map((b) => [b.textContent, b.getAttribute("aria-pressed")]);
  expect(tabs).toEqual([["All", "true"], ["Shows", "false"], ["Episodes", "false"], ["Categories", "false"], ["Library", "false"]]);
});
