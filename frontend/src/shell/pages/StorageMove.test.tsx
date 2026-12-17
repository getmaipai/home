import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { StorageMove } from "@/shell/pages/StorageMove";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

const FOLDERS = [{ id: "people-files", title: "People's files", level: "basic" as const, folder: "/data/people", source: "record" as const, available: true, sizeBytes: 10, drive: "/" }];

function stub(preflight: unknown, oldCopies: unknown[] = []) {
  const posted: string[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") posted.push(url);
    if (url.endsWith("/move/preflight")) return Promise.resolve(Response.json(preflight));
    if (url.endsWith("/api/storage/move") && init?.method === "POST") return Promise.resolve(Response.json({ moveId: "m1" }, { status: 202 }));
    return Promise.resolve(Response.json({ oldCopies }));
  }) as unknown as typeof fetch;
  return posted;
}

async function check(view: ReturnType<typeof renderWithQueryClient>) {
  fireEvent.click(view.getByRole("combobox", { name: "Folder to move" }));
  fireEvent.click(await view.findByRole("option", { name: "People's files" }));
  fireEvent.change(view.getByRole("textbox", { name: "New folder" }), { target: { value: "/mnt/disk/people" } });
  fireEvent.click(view.getByRole("button", { name: "Check" }));
}

describe("StorageMove", () => {
  test("a refused check shows why and offers no Move", async () => {
    stub({ ok: false, problems: ["Not enough room on that drive."], notes: [], sizes: [] });
    const view = renderWithQueryClient(<StorageMove folders={FOLDERS} />);
    await check(view);
    await waitFor(() => expect(view.getByText("Not enough room on that drive.")).toBeTruthy());
    expect(view.queryByRole("button", { name: "Move" })).toBeNull();
  });

  test("a good check moves only after the confirmation", async () => {
    const posted = stub({ ok: true, problems: [], notes: [], sizes: [{ classId: "people-files", title: "People's files", from: "/data/people", to: "/mnt/disk/people", bytes: 10, sameVolume: false, kind: "copy" }] });
    const view = renderWithQueryClient(<StorageMove folders={FOLDERS} />);
    await check(view);
    fireEvent.click(await view.findByRole("button", { name: "Move" }));
    expect(posted.some((url) => url.endsWith("/api/storage/move"))).toBe(false);
    fireEvent.click(await view.findByRole("button", { name: "Move and restart" }));
    await waitFor(() => expect(posted.some((url) => url.endsWith("/api/storage/move"))).toBe(true));
  });

  test("an old copy that may not be deleted shows why, with no delete button", async () => {
    stub({}, [{ classId: "people-files", moveId: "m1", path: "/data/people", deletable: false, reason: "Backups do not include people's files yet." }]);
    const view = renderWithQueryClient(<StorageMove folders={FOLDERS} />);
    await waitFor(() => expect(view.getByText("Backups do not include people's files yet.")).toBeTruthy());
    expect(view.queryByRole("button", { name: "Delete old copy" })).toBeNull();
  });
});
