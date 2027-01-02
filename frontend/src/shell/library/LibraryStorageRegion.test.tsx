import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { LibraryStorage } from "@/shell/library/LibraryStorage";
import { FilesPage } from "@/shell/pages/FilesPage";
import { ToastProvider } from "@maipai/ui/src/primitives/Toast";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import { stubMatchMedia } from "../../../tests/stubMatchMedia";
import type { Roster } from "@/lib/api";

afterEach(() => { cleanup(); localStorage.clear(); });
function person(): Roster {
  return { id: "person-me", display_name: "Nova", nickname: null, role: "owner", avatar_seed: "person-me", source: "hub", local_only: false, created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z", deleted_at: null, enabled: true, guest_expires_at: null, controls: null, memorialized_at: null, hlc: "1788000000000:0:test", hasSecret: true } as Roster;
}
function serveUsage(answers: unknown[]) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : input.toString();
    if (url === "/api/storage/usage") { calls.push(url); return Promise.resolve(Response.json(answers[Math.min(calls.length - 1, answers.length - 1)])); }
    if (url.startsWith("/api/library/summary")) return Promise.resolve(Response.json({ items: 0, bytes: 0, per_kind: {}, trash: { items: 0, bytes: 0 }, expiring: { items: 0, bytes: 0 } }));
    if (url.startsWith("/api/library?")) return Promise.resolve(Response.json({ items: [], next_cursor: null }));
    if (url === "/api/trash") return Promise.resolve(Response.json({ rows: [] }));
    if (url === "/api/people") return Promise.resolve(Response.json([]));
    return Promise.resolve(Response.json([]));
  }) as unknown as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

describe("LibraryStorage", () => {
  test("while storage is still loading the meter holds its space and shows no error (UI-SPEED-03)", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    try {
      renderWithQueryClient(<LibraryStorage me={person()} />);
      await waitFor(() => expect(document.querySelector('[data-slot="library-storage-loading"]')).not.toBeNull());
      expect(document.body.textContent).not.toContain("Storage did not load.");
    } finally { globalThis.fetch = original; }
  });

  test("the Files count line keeps its height before the count arrives (UI-SPEED-03)", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    stubMatchMedia({ "(max-width: 639.98px)": false, "(min-width: 1024px)": true, "(min-width: 960px)": true });
    try {
      renderWithQueryClient(<ToastProvider><MemoryRouter><FilesPage person={person()} /></MemoryRouter></ToastProvider>);
      await waitFor(() => expect(document.querySelector('[data-testid="library-page"]')).not.toBeNull());
      expect(document.querySelector('[data-slot="library-headline"]')?.textContent).toBe("\u00a0");
    } finally { globalThis.fetch = original; }
  });

  test("a missing people list shows the storage region error without throwing", async () => {
    const server = serveUsage([{ people: undefined }]);
    try {
      renderWithQueryClient(<><p>sibling</p><LibraryStorage me={person()} /></>);
      await waitFor(() => expect(document.body.textContent).toContain("Storage did not load. Check your connection, then try again."));
      expect(document.body.textContent).toContain("sibling");
    } finally { server.restore(); }
  });

  test("a storage answer with the wrong shape shows the retry row and the page keeps rendering", async () => {
    const server = serveUsage([{}]);
    const originalError = console.error;
    console.error = () => {};
    try {
      renderWithQueryClient(<><p>sibling</p><LibraryStorage me={person()} /></>);
      await waitFor(() => expect(document.body.textContent).toContain("Storage did not load."));
      expect(document.body.textContent).toContain("sibling");
      expect(document.querySelector('[data-testid="library-storage"]')).toBeNull();
    } finally { console.error = originalError; server.restore(); }
  });

  test("Try again refetches and shows the meter", async () => {
    const server = serveUsage([{}, { people: [{ personId: "person-me", usageBytes: 10, capBytes: 100, byKind: [] }] }]);
    const originalError = console.error;
    console.error = () => {};
    try {
      renderWithQueryClient(<LibraryStorage me={person()} />);
      await waitFor(() => expect(document.body.textContent).toContain("Storage did not load."));
      fireEvent.click(within(document.body).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(document.querySelector('[data-testid="library-storage"]')).not.toBeNull());
      expect(server.calls.length).toBeGreaterThanOrEqual(2);
    } finally { console.error = originalError; server.restore(); }
  });

  test("FilesPage keeps the Library when the storage answer is wrong", async () => {
    const server = serveUsage([{}]);
    stubMatchMedia({ "(max-width: 639.98px)": false, "(min-width: 1024px)": true, "(min-width: 960px)": true });
    const originalError = console.error;
    console.error = () => {};
    try {
      renderWithQueryClient(<ToastProvider><MemoryRouter><FilesPage person={person()} /></MemoryRouter></ToastProvider>);
      await waitFor(() => expect(document.querySelector('[data-testid="library-page"]')).not.toBeNull());
      await waitFor(() => expect(document.body.textContent).toContain("Storage did not load."));
    } finally { console.error = originalError; server.restore(); }
  });
});
