import { describe, test, mock, afterEach, expect } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { OwnMemories } from "@/apps/memory/PersonMemories";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { MemoryRecordWithDevice as MemoryRecord } from "@/lib/api";
import { waitForGone } from "../../../tests/waitForGone";

afterEach(cleanup);

// getmaipai/home#123: this component (and its test coverage) used to be
// MemoryPage.tsx/MemoryPage.test.tsx. Commit 7fe8d9e7 (HOME-UI-02d)
// renamed the component to PersonMemories.tsx's OwnMemories but deleted
// the 559-line test file outright, with no replacement - a real,
// live archiveMemory() call site (below) has had zero coverage since.
// This is the minimal regression test asserting exactly what the
// deleted one did: archiving a memory removes it from the list. Not a
// wider rewrite of the retired file's other cases.
function record(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  return {
    id: "mem1042-a1b2c3",
    record_kind: "memory",
    text: "Riff prefers oat milk in coffee",
    category: "preference",
    tier: "durable",
    status: "active",
    scope: "person",
    person: "person-a1b2c3",
    companion_id: null,
    due_at: null,
    subject_id: null,
    source: "conversation-turn-8831",
    importance: 0.4,
    pinned: false,
    sensitive: false,
    child_disclosure: null,
    offer_withheld: null,
    archived_reason: null,
    child_disclosure_set_by: null,
    child_disclosure_set_at: null,
    fact_confidence: 0.95,
    confidence_evidence: [],
    conflicts_with: [],
    fact_type: null, belief_status: null, origin: null, cardinality: null, derived_from: null, blocked_until: null,
    uses: 3,
    retrieval_feedback: { corrections: 0, last_corrected_at: null },
    created_at: "2026-08-01T09:00:00Z",
    last_used_at: "2026-09-02T18:30:00Z",
    valid_from: null,
    valid_to: null,
    expired_at: null,
    superseded_by: null,
    embedding_space: "hub-bge-m3",
    hlc: "1756800000000:0:a1b2c3",
    deleted_at: null,
    ...overrides,
    folder_id: overrides.folder_id ?? null,
    created_by: overrides.created_by ?? null,
  };
}

// The Memory page reads /api/memory/page: records, the total, and the next cursor.
const page = (records: unknown[]) => ({ records, total: records.length, next_cursor: null });

describe("OwnMemories", () => {
  test("faded memories show their count up front and restore refreshes both lists", async () => {
    let restored = false;
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.includes("/faded-id/restore")) { restored = true; return Promise.resolve(new Response(JSON.stringify(record({ id: "faded-id", text: "Old memory", status: "active" })), { status: 200 })); }
      if (url.includes("state=faded")) return Promise.resolve(new Response(JSON.stringify(page(restored ? [] : [record({ id: "faded-id", text: "Old memory", status: "archived" })])), { status: 200 }));
      if (url.includes("/api/memory")) return Promise.resolve(new Response(JSON.stringify(page([])), { status: 200 }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByRole, findByText, queryByText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      expect(queryByText("Old memory")).toBeNull();
      fireEvent.click(await findByRole("button", { name: /Faded/ }));
      await findByText("Old memory");
      fireEvent.click(await findByRole("button", { name: 'Restore "Old memory"' }));
      await waitForGone(() => queryByText("Old memory"));
    } finally { globalThis.fetch = original; }
  });
  test("archiving a memory removes it from the list", async () => {
    // Stateful, not a fixed fixture (same convention PeopleAndThings.test.tsx's
    // "tapping Confirm..." test uses): handleArchive() invalidates
    // ["memory-list", "me"], so a stub that always returns the same
    // array regardless of the archive call would never actually prove
    // removal.
    let archived = false;
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.includes("/mem1042-a1b2c3/archive")) {
        archived = true;
        return Promise.resolve(new Response(JSON.stringify({ ...record(), status: "archived" }), { status: 200 }));
      }
      if (url.includes("/api/memory")) {
        return Promise.resolve(new Response(JSON.stringify(page(archived ? [] : [record()])), { status: 200 }));
      }
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByRole, queryByText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      const archiveButton = await findByRole("button", { name: 'Archive "Riff prefers oat milk in coffee"' });
      fireEvent.click(archiveButton);
      await waitForGone(() => queryByText("Riff prefers oat milk in coffee"));
    } finally {
      globalThis.fetch = original;
    }
  });

  test("editing a memory saves the new text and refreshes the list", async () => {
    let edited = false;
    let submitted = "";
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (init?.method === "POST" && url.endsWith("/mem1042-a1b2c3/edit")) {
        submitted = JSON.parse(String(init.body)).text;
        edited = true;
        return Promise.resolve(new Response(JSON.stringify(record({ text: submitted })), { status: 200 }));
      }
      if (url.includes("/api/memory")) return Promise.resolve(new Response(JSON.stringify(page([record(edited ? { text: submitted } : {})])), { status: 200 }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByRole, findByLabelText, findByText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      fireEvent.click(await findByRole("button", { name: 'Edit "Riff prefers oat milk in coffee"' }));
      const input = await findByLabelText("Edit memory");
      fireEvent.change(input, { target: { value: "Riff prefers almond milk" } });
      fireEvent.click(await findByRole("button", { name: "Save" }));
      await findByText("Riff prefers almond milk");
      expect(submitted).toBe("Riff prefers almond milk");
    } finally { globalThis.fetch = original; }
  });

  test("the edit field takes the row's free width and Save stays off until the text changes (memory-r2 D12, D1)", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/memory")) return Promise.resolve(new Response(JSON.stringify(page([record()])), { status: 200 }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByRole, findByLabelText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      fireEvent.click(await findByRole("button", { name: 'Edit "Riff prefers oat milk in coffee"' }));
      const input = await findByLabelText("Edit memory");
      expect(input.parentElement?.className).toContain("flex-1");
      expect((await findByRole("button", { name: "Save" })).hasAttribute("disabled")).toBe(true);
      fireEvent.change(input, { target: { value: "Riff prefers almond milk" } });
      expect((await findByRole("button", { name: "Save" })).hasAttribute("disabled")).toBe(false);
    } finally { globalThis.fetch = original; }
  });

  test("household memories show their author or the legacy null label", async () => {
    const rows = [
      record({ id: "household-authored", scope: "household", person: null, created_by: "person-sage01" }),
      record({ id: "household-legacy", scope: "household", person: null, created_by: null }),
    ];
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/people")) return Promise.resolve(new Response(JSON.stringify([{ id: "person-sage01", display_name: "Sage" }]), { status: 200 }));
      if (url.includes("/api/memory")) return Promise.resolve(new Response(JSON.stringify(page(rows)), { status: 200 }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      await findByText(/Added by Sage/);
      await findByText(/Added before authors were kept/);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("a robot's rapport and its own facts sit under \"<robot name>'s memories\", apart from ordinary memories", async () => {
    const rows = [
      record({ id: "mem-plain", text: "Pippa prefers oat milk" }),
      record({ id: "mem-rover-a", text: "Pippa and Rover share the walrus joke", device_id: "device-aaaaaa", device_name: "Rover" }),
      record({ id: "mem-rover-b", text: "Rover likes teal", scope: "household", person: null, device_id: "device-aaaaaa", device_name: "Rover" }),
      record({ id: "mem-atlas", text: "Pippa tells Atlas about giraffes", device_id: "device-bbbbbb", device_name: "Atlas" }),
    ];
    const original = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/memory")) return Promise.resolve(new Response(JSON.stringify(page(rows)), { status: 200 }));
      throw new Error(`unstubbed fetch: ${url}`);
    }) as unknown as typeof fetch;
    try {
      const { findByRole, getByText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      const rover = await findByRole("heading", { name: "Rover's memories" });
      const atlas = await findByRole("heading", { name: "Atlas's memories" });
      const roverSection = rover.closest("section")!;
      const atlasSection = atlas.closest("section")!;
      expect(roverSection.textContent).toContain("Pippa and Rover share the walrus joke");
      expect(roverSection.textContent).toContain("Rover likes teal");
      expect(roverSection.textContent).not.toContain("giraffes");
      expect(atlasSection.textContent).toContain("Pippa tells Atlas about giraffes");
      expect(roverSection.contains(getByText("Pippa prefers oat milk"))).toBe(false);
      expect(atlasSection.contains(getByText("Pippa prefers oat milk"))).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });
});
