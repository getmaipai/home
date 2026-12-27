import { describe, test, afterEach, expect } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { MemoryPage } from "@/apps/memory/MemoryPage";
import type { Roster } from "@/lib/api";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

// The learned-facts screen on /memory: what Home learned about the signed-in person, with Accept, Edit and Forget on the existing learning routes.
const PERSON = { id: "person-a1b2c3", displayName: "Riff", role: "adult" } as unknown as Roster;
const FACT = { id: "mem-a1b2c3d4e5f6", text: "Plays video games.", status: "confirmed", origin: "told_self", evidence_count: 1, groups: 1, first_at: null, last_at: null, source: "You told me", guess: false };
const GUESS = { ...FACT, id: "mem-f6e5d4c3b2a1", text: "Speaks Portuguese.", status: "seen_once", origin: "observed", source: "I have seen it once", guess: true };

function stub(state: { facts: (typeof FACT)[]; guesses: (typeof FACT)[] }, calls: string[]) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    const method = init?.method ?? "GET";
    if (url.includes("/api/learning/") && method !== "GET") {
      calls.push(`${method} ${url.slice(url.indexOf("/api/"))}${init?.body ? ` ${String(init.body)}` : ""}`);
      const id = url.split("/facts/")[1]!.split("/")[0]!;
      if (method === "DELETE") { state.facts = state.facts.filter((f) => f.id !== id); state.guesses = state.guesses.filter((f) => f.id !== id); }
      return json({ id });
    }
    if (url.includes("/api/learning/people/")) return json({ ...state, count: state.facts.length + state.guesses.length, own: true });
    if (url.includes("/api/memory-review")) return json({ items: [], total: 0 });
    if (url.includes("/api/memory/page")) return json({ records: [], total: 0, next_cursor: null });
    if (url.includes("/api/people")) return json([]);
    return json({});
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

const page = () => renderWithQueryClient(<MemoryRouter initialEntries={["/memory"]}><MemoryPage person={PERSON} /></MemoryRouter>);

describe("the learned facts on the Memory screen", () => {
  test("facts and guesses show with where they came from", async () => {
    const restore = stub({ facts: [FACT], guesses: [GUESS] }, []);
    try {
      const view = page();
      expect(await view.findByText("Learned about you (2)")).toBeTruthy();
      expect(view.getByText("Plays video games.")).toBeTruthy();
      expect(view.getByText("You told me")).toBeTruthy();
      expect(view.getByText("A guess · I have seen it once")).toBeTruthy();
    } finally { restore(); }
  });

  test("Accept, Edit and Forget each call the learning route for that fact", async () => {
    const calls: string[] = [];
    const restore = stub({ facts: [FACT], guesses: [GUESS] }, calls);
    try {
      const view = page();
      fireEvent.click(await view.findByLabelText('Accept "Speaks Portuguese."'));
      await waitFor(() => expect(calls.length).toBe(1));
      fireEvent.click(view.getByLabelText('Edit "Plays video games."'));
      fireEvent.change(view.getByLabelText("Edit learned fact"), { target: { value: "Plays board games." } });
      await waitFor(() => expect((view.getByText("Save") as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(view.getByText("Save"));
      await waitFor(() => expect(calls.length).toBe(2));
      fireEvent.click(await view.findByLabelText('Forget "Plays video games."'));
      fireEvent.click(await view.findByText("Yes, forget it"));
      await waitFor(() => expect(view.queryByText("Plays video games.")).toBeNull());
      expect(calls).toEqual([
        "POST /api/learning/facts/mem-f6e5d4c3b2a1/right",
        'POST /api/learning/facts/mem-a1b2c3d4e5f6/edit {"text":"Plays board games."}',
        "DELETE /api/learning/facts/mem-a1b2c3d4e5f6",
      ]);
    } finally { restore(); }
  }, 20000);

  test("nothing learned shows no section", async () => {
    const restore = stub({ facts: [], guesses: [] }, []);
    try {
      const view = page();
      await waitFor(() => expect(view.queryByText(/Showing/)).not.toBeNull());
      expect(view.queryByText(/^Learned about you/)).toBeNull();
    } finally { restore(); }
  });
});
