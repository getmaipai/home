import { describe, test, afterEach, expect } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { OwnMemories } from "@/apps/memory/PersonMemories";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";
import type { MemoryRecordWithDevice as MemoryRecord } from "@/lib/api";

afterEach(cleanup);

// MEM-04: the Memory screen's Edit opens an inline field, Save sends the text with the loaded version, and a refusal is shown plainly.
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

const page = (records: MemoryRecord[]) => ({ records, total: records.length, next_cursor: null });
const NAME = 'Edit "Riff prefers oat milk in coffee"';

function stub(editReply: () => Response, seen: { body?: Record<string, unknown> }) {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.endsWith("/mem1042-a1b2c3/edit")) {
      seen.body = JSON.parse(String(init.body));
      return Promise.resolve(editReply());
    }
    if (url.includes("/api/memory")) return Promise.resolve(new Response(JSON.stringify(page([record()])), { status: 200 }));
    throw new Error(`unstubbed fetch: ${url}`);
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = original; };
}

describe("Memory screen: edit a memory", () => {
  test("Edit opens an inline field and Save sends the text with the loaded version", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const restore = stub(() => new Response(JSON.stringify(record({ text: "Riff prefers almond milk" })), { status: 200 }), seen);
    try {
      const { findByRole, findByLabelText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      fireEvent.click(await findByRole("button", { name: NAME }));
      fireEvent.change(await findByLabelText("Edit memory"), { target: { value: "Riff prefers almond milk" } });
      fireEvent.click(await findByRole("button", { name: "Save" }));
      await findByRole("button", { name: NAME });
      expect(seen.body).toEqual({ text: "Riff prefers almond milk", expected_hlc: "1756800000000:0:a1b2c3" });
    } finally { restore(); }
  });

  test("a refused save shows the plain message and keeps the field open", async () => {
    const seen: { body?: Record<string, unknown> } = {};
    const message = "This memory changed since you opened it. Close the editor, reload the Memory page and edit it again.";
    const restore = stub(() => new Response(JSON.stringify({ error: message }), { status: 409 }), seen);
    try {
      const { findByRole, findByLabelText, findByText } = renderWithQueryClient(<OwnMemories filterIds={null} actorIsAdult={false} />);
      fireEvent.click(await findByRole("button", { name: NAME }));
      fireEvent.change(await findByLabelText("Edit memory"), { target: { value: "Riff prefers almond milk" } });
      fireEvent.click(await findByRole("button", { name: "Save" }));
      await findByText(message);
      expect(await findByLabelText("Edit memory")).toBeTruthy();
    } finally { restore(); }
  });
});
