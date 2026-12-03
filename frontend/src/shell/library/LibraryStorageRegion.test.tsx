import { afterEach, describe, expect, mock, test } from "bun:test";
import { Component, type ReactNode } from "react";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { LibraryStorage } from "@/shell/library/LibraryStorage";
import { LibraryStorageRegion } from "@/shell/library/LibraryStorageRegion";
import { FilesPage } from "@/shell/pages/FilesPage";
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

class CaptureError extends Component<{ onError: (error: Error) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { this.props.onError(error); }
  render() { return this.state.failed ? null : this.props.children; }
}

describe("LibraryStorageRegion", () => {
  test("a bare storage widget throws when the answer has the wrong shape", async () => {
    const server = serveUsage([{}]);
    const errors: Error[] = [];
    try {
      renderWithQueryClient(<CaptureError onError={(error) => errors.push(error)}><LibraryStorage me={person()} /></CaptureError>);
      await waitFor(() => expect(errors.some((error) => error.message.includes("people.find"))).toBe(true));
    } finally { server.restore(); }
  });

  test("a storage answer with the wrong shape shows the retry row and the page keeps rendering", async () => {
    const server = serveUsage([{}]);
    const originalError = console.error;
    console.error = () => {};
    try {
      renderWithQueryClient(<><p>sibling</p><LibraryStorageRegion me={person()} /></>);
      await waitFor(() => expect(document.body.textContent).toContain("Could not load this."));
      expect(document.body.textContent).toContain("sibling");
      expect(document.querySelector('[data-testid="library-storage"]')).toBeNull();
    } finally { console.error = originalError; server.restore(); }
  });

  test("Try again refetches and shows the meter", async () => {
    const server = serveUsage([{}, { people: [{ personId: "person-me", usageBytes: 10, capBytes: 100, byKind: [] }] }]);
    const originalError = console.error;
    console.error = () => {};
    try {
      renderWithQueryClient(<LibraryStorageRegion me={person()} />);
      await waitFor(() => expect(document.body.textContent).toContain("Could not load this."));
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
      renderWithQueryClient(<MemoryRouter><FilesPage person={person()} /></MemoryRouter>);
      await waitFor(() => expect(document.querySelector('[data-testid="library-page"]')).not.toBeNull());
      await waitFor(() => expect(document.body.textContent).toContain("Could not load this."));
    } finally { console.error = originalError; server.restore(); }
  });
});
