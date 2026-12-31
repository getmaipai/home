import { afterEach, beforeEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { api, type CompanionCard, type CompanionDetail, type CompanionList } from "@/lib/api";
import { CompanionDetailPage, CompanionsPage } from "@/shell/pages/CompanionsPage";
import { companionWorkMarker, markCompanionWorkSeen, readWorkSeenAt } from "@/shell/companionWork";

// COMP-05: the avatar's quiet marker for background work, from the standing-work rows the Tasks tab reads.
const originals = { companions: api.companions, companion: api.companion, companionActivity: api.companionActivity, stackVoices: api.stackVoices, synthCredits: api.synthCredits, synthLife: api.synthLife };
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); Object.assign(api, originals); localStorage.clear(); });

const row = (state: string, extra: Record<string, unknown> = {}) => ({ id: `${state}-${Math.random()}`, kind: "errand", title: "Library books", state, created_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z", ...extra });

test("priority: needs you beats working beats done, and nothing shows for no work", () => {
  expect(companionWorkMarker([row("done"), row("running"), row("running", { needs_you: true })], 0)).toBe("needs-you");
  expect(companionWorkMarker([row("done"), row("running")], 0)).toBe("working");
  expect(companionWorkMarker([row("done")], 0)).toBe("done");
  expect(companionWorkMarker([], 0)).toBeNull();
  expect(companionWorkMarker(undefined, 0)).toBeNull();
  expect(companionWorkMarker([row("failed"), { ...row("done"), kind: "chat" }], 0)).toBeNull();
});

test("a standing schedule is not busy, a finished one is done; done clears once seen", () => {
  expect(companionWorkMarker([row("running", { kind: "schedule" }), row("running", { kind: "watch" })], 0)).toBeNull();
  expect(companionWorkMarker([row("done", { kind: "watch" })], 0)).toBe("done");
  expect(companionWorkMarker([row("done")], Date.parse("2026-12-21T00:00:00Z"))).toBeNull();
  expect(companionWorkMarker([row("done", { updated_at: "2026-12-22T00:00:00Z" })], Date.parse("2026-12-21T00:00:00Z"))).toBe("done");
});

function detail(): CompanionDetail {
  return { id: "sprout", name: "Sprout", type: "child", type_label: "Child", tagline: "A friend", who_can_use: "Family", dials: [], voice: "Alba", is_default: false, is_household: false, status: "ready", chats: 0, can_edit: false, can_copy: false, about: "A friend", pronouns: null, interests: [], examples: [], voice_value: "default", voice_is_own: false, voice_setting: null, language: null, speech_rate: null, used_by: null } as CompanionDetail;
}
function stubs(activity: unknown) {
  api.companion = async () => detail();
  api.companionActivity = async () => activity as never;
  api.stackVoices = async () => ({ voices: [] });
  api.synthCredits = async () => ({ shows: [], bands: [], credits: [], films: [] } as never);
  api.synthLife = async () => ({ beats: [] } as never);
}
function openDetail(path = "/companions/sprout") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes><Route path="/companions" element={<CompanionsPage />} /><Route path="/companions/:id" element={<CompanionDetailPage />} /></Routes></MemoryRouter></QueryClientProvider>);
}

test("the companion page header shows needs you and the marker opens the Tasks tab", async () => {
  stubs({ activity: [row("waiting", { needs_you: true }), row("running")] });
  const view = openDetail();
  const marker = await waitFor(() => { const found = view.container.querySelector('[data-marker="needs-you"]'); expect(found).toBeTruthy(); return found as HTMLElement; });
  expect(marker.getAttribute("aria-label")).toBe("Needs you");
  expect(marker.getAttribute("href")).toBe("/companions/sprout?tab=tasks");
});

test("running work shows a quiet working dot on the companion page", async () => {
  stubs({ activity: [row("running")] });
  const view = openDetail();
  await waitFor(() => expect(view.container.querySelector('[data-marker="working"]')).toBeTruthy());
});

test("the done marker clears when the Tasks tab is opened", async () => {
  stubs({ activity: [row("done")] });
  const view = openDetail();
  await waitFor(() => expect(view.container.querySelector('[data-marker="done"]')).toBeTruthy());
  fireEvent.mouseDown(view.getByRole("tab", { name: "Tasks" }), { button: 0 });
  await waitFor(() => expect(view.container.querySelector('[data-marker="done"]')).toBeNull());
  expect(readWorkSeenAt("sprout")).toBeGreaterThan(0);
});

test("an empty {} reply and a companion with no work draw no marker", async () => {
  stubs({});
  const view = openDetail();
  await view.findByRole("tab", { name: "Tasks" });
  expect(view.container.querySelector("[data-marker]")).toBeNull();
});

test("the companion list card carries the marker too", async () => {
  stubs({ activity: [row("running", { needs_you: true })] });
  const card: CompanionCard = { ...detail(), about: undefined } as never;
  api.companions = async (): Promise<CompanionList> => ({ allowed: true, can_create: false, can_discover: false, companions: [card], discover: [], robots: null, default_id: "" });
  const view = openDetail("/companions");
  await waitFor(() => expect(view.container.querySelector('[data-marker="needs-you"]')).toBeTruthy());
});

test("marking seen is per companion", () => {
  markCompanionWorkSeen("sprout");
  expect(readWorkSeenAt("sprout")).toBeGreaterThan(0);
  expect(readWorkSeenAt("riff")).toBe(0);
});

test("the companion page shows one picture: the large hero, none in the header (PREP-44)", async () => {
  stubs({});
  api.companion = async () => ({ ...detail(), portrait: "sprout/v1" });
  const view = openDetail();
  const hero = await view.findByRole("region", { name: "Sprout" });
  expect(hero.querySelectorAll("img").length).toBe(1);
  expect(hero.textContent).not.toContain("Sprout");
  expect(view.getByRole("heading", { level: 1, name: "Sprout" }).closest("header")?.querySelector("img")).toBeNull();
});
