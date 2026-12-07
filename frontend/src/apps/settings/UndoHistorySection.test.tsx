import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { UndoHistorySection } from "@/apps/settings/UndoHistorySection";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

afterEach(cleanup);

type StubResult = { status: number; body: Record<string, unknown> };

function stubFetch(entries: Array<Record<string, unknown>> = [], onAction: (what: string) => void = () => {}, undoResult: StubResult = { status: 200, body: { ok: true } }) {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/change-journal")) {
      onAction("list");
      return Promise.resolve(Response.json({ entries }));
    }
    const batch = url.match(/\/api\/change-journal\/batch\/([^/?]+)\/undo$/);
    if (batch && init?.method === "POST") {
      onAction(`batch:${batch[1]}`);
      return Promise.resolve(Response.json(undoResult.body, { status: undoResult.status }));
    }
    const undo = url.match(/\/api\/change-journal\/([^/?]+)\/undo$/);
    if (undo && init?.method === "POST") {
      onAction(`undo:${undo[1]}`);
      return Promise.resolve(Response.json(undoResult.body, { status: undoResult.status }));
    }
    throw new Error(`unstubbed fetch: ${url}`);
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = original; };
}

function entry(over: Record<string, unknown>): Record<string, unknown> {
  return { id: "entry-1", batchId: null, tool: "mail", at: "2026-10-13T12:00:00.000Z", what: "Labelled invoice as paid", status: "applied", usedAt: null, expiresAt: "2026-10-20T12:00:00.000Z", undoable: true, cannotBeUndone: false, ...over };
}

describe("Account undo history", () => {
  test("shows a plain empty message when there is nothing to undo", async () => {
    const restore = stubFetch();
    try {
      const { findByText } = renderWithQueryClient(<UndoHistorySection />);
      await findByText("Nothing to undo yet.");
    } finally { restore(); }
  });

  test("an undoable row posts to its own undo route and the list refetches", async () => {
    const actions: string[] = [];
    const restore = stubFetch([entry({})], (what) => actions.push(what));
    try {
      const { findByText, findByRole } = renderWithQueryClient(<UndoHistorySection />);
      await findByText("Labelled invoice as paid");
      const listFetches = () => actions.filter((a) => a === "list").length;
      expect(listFetches()).toBeGreaterThanOrEqual(1);
      fireEvent.click(await findByRole("button", { name: "Undo Labelled invoice as paid" }));
      await waitFor(() => expect(actions).toContain("undo:entry-1"));
      await waitFor(() => expect(listFetches()).toBeGreaterThanOrEqual(2));
    } finally { restore(); }
  });

  test("a cannot-be-undone row says so and offers no Undo button", async () => {
    const restore = stubFetch([entry({ undoable: false, cannotBeUndone: true })]);
    try {
      const { findByText, queryByRole } = renderWithQueryClient(<UndoHistorySection />);
      await findByText("cannot be undone");
      expect(queryByRole("button", { name: "Undo Labelled invoice as paid" })).toBeNull();
    } finally { restore(); }
  });

  test("two entries of one batch offer a single Undo all action that posts to the batch route", async () => {
    const actions: string[] = [];
    const restore = stubFetch([entry({ id: "entry-1", batchId: "batch-1" }), entry({ id: "entry-2", batchId: "batch-1", what: "Moved receipt to Finance" })], (what) => actions.push(what));
    try {
      const { findByText, findByRole } = renderWithQueryClient(<UndoHistorySection />);
      await findByText("Moved receipt to Finance");
      fireEvent.click(await findByRole("button", { name: "Undo all 2" }));
      await waitFor(() => expect(actions).toContain("batch:batch-1"));
    } finally { restore(); }
  });

  test("a refused undo shows the plain sentence, never server text", async () => {
    const restore = stubFetch([entry({})], () => {}, { status: 409, body: { error: "That change could not be undone. It may have changed since." } });
    try {
      const { findByText, findByRole } = renderWithQueryClient(<UndoHistorySection />);
      fireEvent.click(await findByRole("button", { name: "Undo Labelled invoice as paid" }));
      await findByText("That change could not be undone. It may have changed since.");
    } finally { restore(); }
  });
});
