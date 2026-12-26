// Shared fixtures for the Projects screen tests: the hub answers the screens read, as plain data.
import { mock } from "bun:test";
import type { ReactElement } from "react";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@maipai/ui/src/ui/tooltip";
import type { Roster } from "@/lib/api";
import type { CodeSession } from "@/apps/code/codeApi";

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
export const session = (id: string, title: string, state: CodeSession["state"], minutes: number, files = 0): CodeSession => ({
  id, title, state, environment_id: "cenv-pcdemoindigo01", mode: "ask", repo: { kind: "none", base_branch: "main", work_branch: "code/demo" },
  changes: { files, additions: files * 4, deletions: files }, last_activity_at: minutesAgo(minutes),
});
export const SESSIONS: CodeSession[] = [
  session("csess-demoactive", "Sort the notes newest first", "needs_you", 3, 2),
  session("csess-demodone", "Add a dark theme to the site header", "done", 190, 3),
  session("csess-demofailed", "Move the contact form to the new mail host", "failed", 75),
];
export const ENVIRONMENTS = { default_id: "cenv-default", environments: [
  { id: "cenv-default", name: "Default", computer: "Hub" },
  { id: "computer:pcdemoindigo01", name: "Indigo Studio", computer: "Indigo Studio", folders: ["bramble-notes", "clover-site"], online: true, level: "folders" },
] };
export const person = (): Roster => ({ id: "person-sage", display_name: "Sage", nickname: null, role: "owner", avatar_seed: "person-sage", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true, age_band: "adult" } as Roster);

/** Answers the three calls the screens make; `allowed: false` is a person whose Coding is off. */
export function hubAnswers(allowed = true): typeof fetch {
  return mock((input: RequestInfo | URL) => {
    const path = new URL(typeof input === "string" ? input : input.toString(), "http://hub.example.com").pathname;
    if (path === "/api/settings/coding-access") return Promise.resolve(Response.json({ allowed, can_create: allowed }));
    if (!allowed) return Promise.resolve(Response.json({ error: "Not allowed" }, { status: 403 }));
    if (path === "/api/code/sessions/environments") return Promise.resolve(Response.json(ENVIRONMENTS));
    if (path === "/api/code/sessions") return Promise.resolve(Response.json(SESSIONS));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
}

export function renderAt(ui: ReactElement, path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><TooltipProvider><MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter></TooltipProvider></QueryClientProvider>);
}
