// AD-SHEET-01: the broom's state on a screen is worked out from the skip plan.
import { expect, test } from "bun:test";
import { adMarkOf, adRangesOf } from "./AdDetailsSheet";
import type { SkipPlan } from "./skipPlan";

const plan = (over: Partial<SkipPlan>): SkipPlan => ({ state: "ready", ranges: [], ...over } as SkipPlan);
const ad = (start: number, end: number, status?: string) => ({ startSec: start, endSec: end, kind: "ad", status });

test("held and rejected ranges are not counted as ads", () => {
  expect(adRangesOf([ad(0, 30), ad(40, 50, "held"), ad(60, 70, "rejected"), { startSec: 1, endSec: 2, kind: "intro" }])).toHaveLength(1);
});

test("the broom: not scanned, scanning, none found, found and kept, skipped", () => {
  expect(adMarkOf(null, null)).toBeNull();
  expect(adMarkOf(plan({ state: "not_processed" }), null)).toMatchObject({ tone: "muted" });
  expect(adMarkOf(plan({ state: "processing" }), null)).toMatchObject({ tone: "muted" });
  expect(adMarkOf(plan({ state: "processing" }), { phase: "listening", label: "x", percent: 10, can_retry: false, reason: null, stage: "Transcribing", progress: 40 })).toMatchObject({ busy: true, progress: 40 });
  expect(adMarkOf(plan({}), null)).toMatchObject({ tone: "muted", label: "No ads found" });
  expect(adMarkOf(plan({ ranges: [ad(0, 60), ad(100, 160)], ad: { found_seconds: 120, will_skip_seconds: 0, skipped_seconds: 0, can_play_clean: true, can_analyse: false, duration_s: 600 } }), null)).toMatchObject({ tone: "warn", badge: 2 });
  expect(adMarkOf(plan({ ranges: [ad(0, 60)], ad: { found_seconds: 60, will_skip_seconds: 60, skipped_seconds: 0, can_play_clean: false, can_analyse: false, duration_s: 600 } }), null)).toMatchObject({ tone: "ok", badge: 1 });
});

import { afterEach, mock } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdDetailsHost, openAdDetails } from "./AdDetailsSheet";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

test("the broom opens a small menu with Clean ads and Play with ads, and no list of ads", async () => {
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ state: "not_processed", ranges: [], watch: null, ad: { found_seconds: 0, will_skip_seconds: 0, skipped_seconds: 0, can_play_clean: false, can_analyse: true, duration_s: 600 } }), { status: 200 })) as unknown as typeof fetch;
  const view = render(<QueryClientProvider client={new QueryClient()}><AdDetailsHost /></QueryClientProvider>);
  await act(async () => { openAdDetails("ep1"); await new Promise((resolve) => setTimeout(resolve, 20)); });
  const text = document.body.textContent ?? "";
  expect(text).toContain("Clean ads");
  expect(text).toContain("Play with ads");
  expect(text).not.toContain("Play without ads");
  expect(text).not.toContain("Not an ad");
  view.unmount();
});
