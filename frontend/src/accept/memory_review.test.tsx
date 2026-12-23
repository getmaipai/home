import { describe, test, afterEach, expect } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { OwnMemories } from "@/apps/memory/PersonMemories";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

// MEM-03: the Memory screen's Review list shows each held fact with the words said and why it was held; Accept saves it, Discard drops it.
const ITEM = { id: "rev-a1b2c3", person_id: "person-a1b2c3", text: "Vincent loves horror movies", evidence: "my friend Vincent loves horror movies", reason: "about_other", replaces: false, created_at: "2026-12-20T09:00:00Z", expires_at: "2027-01-19T09:00:00Z" };
const HEALTH = { ...ITEM, id: "rev-d4e5f6", text: "Riff was diagnosed with asthma", evidence: "diagnosed with asthma", reason: "health", replaces: true };

function stub(items: unknown[], calls: string[]) {
  const original = globalThis.fetch;
  let waiting = [...items] as Array<{ id: string }>;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    if (init?.method === "POST" && url.includes("/api/memory-review/")) {
      calls.push(`${init.method} ${url.slice(url.indexOf("/api/"))}`);
      const id = url.split("/api/memory-review/")[1]!.split("/")[0]!;
      waiting = waiting.filter((i) => i.id !== id);
      return json({ ok: true, discarded: true });
    }
    if (url.includes("/api/memory-review")) return json({ items: waiting, total: waiting.length });
    if (url.includes("/api/memory/page")) return json({ records: [], total: 0, next_cursor: null });
    if (url.includes("/api/people")) return json([]);
    return json({});
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

describe("MEM-03: the Review list on the Memory screen", () => {
  test("each held fact shows its words and why it was held, with a count", async () => {
    const restore = stub([ITEM, HEALTH], []);
    try {
      const view = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      expect(await view.findByText("Review (2)")).toBeTruthy();
      expect(view.getByText("Vincent loves horror movies")).toBeTruthy();
      expect(view.getByText('You said: "my friend Vincent loves horror movies"')).toBeTruthy();
      expect(view.getByText("About someone else")).toBeTruthy();
      expect(view.getByText("Health · Replaces an earlier fact")).toBeTruthy();
    } finally { restore(); }
  });

  test("Accept and Discard each send one request and the fact leaves the list", async () => {
    const calls: string[] = [];
    const restore = stub([ITEM, HEALTH], calls);
    try {
      const view = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      fireEvent.click(await view.findByLabelText('Accept "Vincent loves horror movies"'));
      await waitFor(() => expect(view.queryByText("Vincent loves horror movies")).toBeNull());
      fireEvent.click(await view.findByLabelText('Discard "Riff was diagnosed with asthma"'));
      await waitFor(() => expect(view.queryByText("Riff was diagnosed with asthma")).toBeNull());
      expect(calls).toEqual(["POST /api/memory-review/rev-a1b2c3/accept", "POST /api/memory-review/rev-d4e5f6/discard"]);
    } finally { restore(); }
  }, 20000);

  test("nothing waiting shows no Review section", async () => {
    const restore = stub([], []);
    try {
      const view = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      await waitFor(() => expect(view.queryByText(/Showing/)).not.toBeNull());
      expect(view.queryByText(/^Review/)).toBeNull();
    } finally { restore(); }
  });
});
