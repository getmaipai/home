import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { api, type CompanionDetail } from "@/lib/api";
import { CompanionDetailPage } from "@/shell/pages/CompanionsPage";

const originals = { companion: api.companion, companionActivity: api.companionActivity, synthCredits: api.synthCredits, synthLife: api.synthLife, stackVoices: api.stackVoices };
afterEach(() => { cleanup(); Object.assign(api, originals); });

test("Companion detail Activity and Tasks tabs show attributed errands", async () => {
  const companion = { id: "sprout", name: "Sprout", type: "child", type_label: "Child", tagline: "A friend", who_can_use: "Family", dials: [], voice: "Alba", is_default: false, is_household: false, status: "ready", chats: 0, can_edit: false, can_copy: false, about: "A friend", pronouns: null, interests: [], examples: [], voice_value: "default", voice_is_own: false, voice_setting: null, language: null, speech_rate: null, used_by: null } as CompanionDetail;
  api.companion = async () => companion;
  api.companionActivity = async () => ({ activity: [{ id: "errand-1", kind: "errand", title: "Pick up library books", state: "waiting", needs_you: true, waiting_reason: "Choose a branch", created_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z", progress: "Checking opening hours" } as never] });
  api.stackVoices = async () => ({ voices: [] });
  api.synthCredits = async () => ({ shows: [], bands: [], credits: [], films: [] } as never);
  api.synthLife = async () => ({ beats: [] } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/companions/sprout"]}><Routes><Route path="/companions/:id" element={<CompanionDetailPage />} /></Routes></MemoryRouter></QueryClientProvider>);
  await waitFor(() => expect(view.getByRole("tab", { name: "Activity" })).toBeTruthy());
  expect((await view.findAllByText("Pick up library books")).length).toBeGreaterThan(0);
  fireEvent.mouseDown(view.getByRole("tab", { name: "Tasks" }), { button: 0 });
  expect((await view.findAllByText("Pick up library books")).length).toBeGreaterThan(0);
  expect(view.getByText("Choose a branch")).toBeTruthy();
});
