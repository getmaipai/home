import { afterEach, describe, expect, jest, mock, test } from "bun:test";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { useMusicEngineCard, useMusicStatus } from "@/shell/pages/MusicEngineCard";
import type { MusicStatus } from "@/lib/musicApi";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); jest.useRealTimers(); globalThis.fetch = originalFetch; });

const status = (engine_state: NonNullable<MusicStatus["engine_state"]>): MusicStatus => ({ can_make: engine_state === "ready", engine_ready: engine_state === "ready", engine_state, limits: null });

function stubStatus(answers: MusicStatus[]) {
  let calls = 0;
  globalThis.fetch = mock(() => { const answer = answers[Math.min(calls, answers.length - 1)]!; calls += 1; return Promise.resolve(Response.json(answer)); }) as unknown as typeof fetch;
  return { calls: () => calls };
}

function Where() { return <p data-testid="where">{useLocation().pathname + useLocation().search}</p>; }
function Harness({ admin, now }: { admin: boolean; now?: number }) {
  const query = useMusicStatus();
  const card = useMusicEngineCard({ status: query.data ?? { can_make: true, engine_ready: true, limits: null }, admin, onRetry: () => void query.refetch(), now });
  return <>{!query.data ? null : card ? <StatusCard {...card} /> : <p>Ready</p>}<Where /></>;
}
/** Move fake time forward and let the pending fetches and renders finish (Bun has no async timer advance). */
const advance = (ms: number) => act(async () => { for (let left = ms; left > 0; left -= 10) { jest.advanceTimersByTime(Math.min(10, left)); for (let i = 0; i < 5; i++) await Promise.resolve(); } });
const show = (admin: boolean, now?: number) => renderWithQueryClient(<MemoryRouter initialEntries={["/apps/audio/create"]}><Harness admin={admin} now={now} /></MemoryRouter>);

describe("useMusicEngineCard", () => {
  test("not installed, admin: a Choose a model button opens Settings, AI and media, AI and models", async () => {
    stubStatus([status("not_installed")]);
    const view = show(true);
    expect(await view.findByText("Set up music")).toBeTruthy();
    expect(view.getByText("Pick a model set. Downloads resume if interrupted.")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Choose a model" }));
    expect(view.getByTestId("where").textContent).toBe("/settings/ai-media/models");
  });

  test("not installed, non-admin: words only, no button and no link", async () => {
    stubStatus([status("not_installed")]);
    const view = show(false);
    expect(await view.findByText("Ask an admin to add a music model")).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByRole("link")).toBeNull();
  });

  test("starting: the status is read again after 2 seconds, and the card goes away once ready", async () => {
    jest.useFakeTimers();
    const fetched = stubStatus([status("starting"), status("ready")]);
    const view = show(true);
    await advance(50);
    expect(view.getByText("Starting the music engine")).toBeTruthy();
    expect(view.getByText("The model is on disk and loading. This takes a few seconds.")).toBeTruthy();
    expect(fetched.calls()).toBe(1);
    await advance(2100);
    expect(fetched.calls()).toBe(2);
    expect(view.queryByText("Starting the music engine")).toBeNull();
    expect(view.getByText("Ready")).toBeTruthy();
    await advance(6000);
    expect(fetched.calls()).toBe(2);
  });

  test("unreachable: Try now asks again", async () => {
    const fetched = stubStatus([status("unreachable")]);
    const view = show(true);
    expect(await view.findByText("The music engine is not answering")).toBeTruthy();
    expect(view.getByText("Home keeps trying.")).toBeTruthy();
    const before = fetched.calls();
    fireEvent.click(view.getByRole("button", { name: "Try now" }));
    await waitFor(() => expect(fetched.calls()).toBeGreaterThan(before));
  });

  test("starting: the line changes at 45 seconds", async () => {
    stubStatus([status("starting")]);
    const early = show(true, 44_000);
    await early.findByText("Starting the music engine");
    expect(early.getByText("The model is on disk and loading. This takes a few seconds.")).toBeTruthy();
    expect(early.queryByText("This is taking longer than usual. Home keeps trying.")).toBeNull();
    cleanup();
    const late = show(true, 46_000);
    await late.findByText("Starting the music engine");
    expect(late.getByText("This is taking longer than usual. Home keeps trying.")).toBeTruthy();
  });
});
