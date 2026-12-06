import { afterEach, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { EpisodeSkipPrep, SkipPrepStatus, skipWatchLabel } from "./SkipPrepStatus";
import { useSkipPlan } from "./useSkipPlan";
import type { SkipWatch } from "./skipPlan";

const realFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });
const watch = (over: Partial<SkipWatch>): SkipWatch => ({ phase: "waiting", label: "Starting", percent: null, can_retry: false, reason: null, ...over });

test("each state reads in calm words with its percent", () => {
  expect(skipWatchLabel(watch({ phase: "waiting" }))).toBe("Starting");
  expect(skipWatchLabel(watch({ phase: "downloading", percent: 42 }))).toBe("Downloading 42%");
  expect(skipWatchLabel(watch({ phase: "listening", percent: 63 }))).toBe("Listening for ads 63%");
  expect(skipWatchLabel(watch({ phase: "listening", percent: null }))).toBe("Listening for ads");
  expect(skipWatchLabel(watch({ phase: "finding" }))).toBe("Finding ads");
  expect(skipWatchLabel(watch({ phase: "failed", can_retry: true }))).toBe("Couldn't finish");
});

test("a bar shows the step's percent; Ready is quiet in the mini player and shown on the episode page", () => {
  const view = render(<SkipPrepStatus watch={watch({ phase: "downloading", percent: 42 })} />);
  const bar = view.getByRole("progressbar");
  expect(bar.getAttribute("aria-valuenow")).toBe("42");
  view.rerender(<SkipPrepStatus watch={watch({ phase: "ready", percent: 100 })} />);
  expect(view.queryByTestId("skip-prep")).toBeNull();
  view.rerender(<SkipPrepStatus watch={watch({ phase: "ready", percent: 100 })} showReady />);
  expect(view.getByTestId("skip-prep").textContent).toContain("Ready");
  view.rerender(<SkipPrepStatus watch={null} showReady />);
  expect(view.queryByTestId("skip-prep")).toBeNull();
});

test("a failed episode offers Try again", () => {
  const retry = mock(() => {});
  const view = render(<SkipPrepStatus watch={watch({ phase: "failed", can_retry: true })} onRetry={retry} />);
  expect(view.queryByRole("progressbar")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

function Probe({ id }: { id: string }) {
  const skip = useSkipPlan(id);
  return <output data-testid="probe">{`${skip.plan?.state ?? "none"}|${skip.watch?.phase ?? "none"}`}</output>;
}

test("the plan is read once; while the Stack works only the watch line keeps updating, and the plan never switches mid-listen", async () => {
  let reads = 0;
  globalThis.fetch = mock(async () => {
    reads++;
    return new Response(JSON.stringify(reads === 1
      ? { state: "not_processed", ranges: [], watch: { phase: "listening", label: "x", percent: 10, can_retry: false, reason: null } }
      : { state: "ready", ranges: [{ id: "r", kind: "ad", startSec: 1, endSec: 2 }], watch: { phase: "ready", label: "Ready", percent: 100, can_retry: false, reason: null } }), { status: 200 });
  }) as unknown as typeof fetch;
  const realSetInterval = globalThis.setInterval;
  // Every interval registered while this renders; the poll is one of them.
  const ticks: Array<() => void> = [];
  globalThis.setInterval = ((fn: () => void) => { ticks.push(fn); return 1 as unknown as ReturnType<typeof setInterval>; }) as typeof setInterval;
  try {
    const view = render(<QueryClientProvider client={new QueryClient()}><Probe id="e1" /></QueryClientProvider>);
    await view.findByText("not_processed|listening");
    // The second read answers a moment later under load: fire the poll again, one awaited act at a time (waitFor would overlap acts), until the watch line turns ready. The plan stays not_processed.
    for (let attempt = 0; attempt < 100 && view.getByTestId("probe").textContent !== "not_processed|ready"; attempt++) {
      await act(async () => { for (const tick of ticks) tick(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    }
    expect(view.getByTestId("probe").textContent).toBe("not_processed|ready");
  } finally { globalThis.setInterval = realSetInterval; }
});

test("the episode page says nothing for a show with ad skipping Off", async () => {
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ state: "not_processed", ranges: [], watch: null }), { status: 200 })) as unknown as typeof fetch;
  const view = render(<ToastProvider><QueryClientProvider client={new QueryClient()}><EpisodeSkipPrep id="e1" /></QueryClientProvider></ToastProvider>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(view.queryByTestId("skip-prep")).toBeNull();
});

test("the episode page shows no status text while a scan waits or runs: the broom carries it", async () => {
  const why = "The Stack has not found this episode in the show's feed yet. Home asks again every minute.";
  globalThis.fetch = mock(async () => new Response(JSON.stringify({ state: "not_processed", ranges: [], watch: { phase: "waiting", label: "Starting", percent: null, can_retry: false, reason: why, stage: "Starting", progress: 0 } }), { status: 200 })) as unknown as typeof fetch;
  const view = render(<ToastProvider><QueryClientProvider client={new QueryClient()}><EpisodeSkipPrep id="e1" /></QueryClientProvider></ToastProvider>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  expect(view.queryByTestId("skip-prep")).toBeNull();
  expect(view.queryByTestId("episode-ad-wait")).toBeNull();
  expect(view.container.textContent).not.toContain("Stack has not found");
});
