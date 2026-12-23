import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { NotesFoldersSection } from "@/shell/pages/NotesFoldersSection";
import { renderWithQueryClient } from "../../tests/renderWithQueryClient";

afterEach(cleanup);

const vaults = (sageReadOnly: boolean) => ({ vaults: [
  { scope: "household", ownerPersonId: null, ownerDisplayName: null, noteCount: 3, readOnly: false },
  { scope: "person", ownerPersonId: "p-sage", ownerDisplayName: "Sage", noteCount: 1, readOnly: sageReadOnly },
  { scope: "person", ownerPersonId: "p-nova", ownerDisplayName: "Nova", noteCount: 0, readOnly: false },
] });

test("each notes folder has a read-only switch, a plain confirm before it turns on, and the save goes to the admin route", async () => {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; method?: string; body?: string }> = [];
  let sageReadOnly = false;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); calls.push({ url, method: init?.method, body: init?.body as string | undefined });
    if (url.endsWith("/api/notes/admin/vaults")) return Promise.resolve(Response.json(vaults(sageReadOnly)));
    if (url.includes("/api/notes/admin/vaults/person/p-sage/read-only")) { sageReadOnly = JSON.parse(String(init?.body)).readOnly; return Promise.resolve(Response.json({ scope: "person", ownerPersonId: "p-sage", readOnly: sageReadOnly })); }
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<NotesFoldersSection />);
    await waitFor(() => view.getByText("Sage"));
    expect(view.getByText("Household notes")).toBeTruthy();
    expect(view.getByText(/1 note\b/)).toBeTruthy();
    const sage = view.getByRole("switch", { name: "Sage's notes are read-only" });
    expect(sage.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sage);
    const dialog = await waitFor(() => within(document.body).getByRole("alertdialog"));
    expect(dialog.textContent).toContain("Make Sage's notes read-only?");
    expect(dialog.textContent).toContain("Nobody, including Sage, can save or import notes there until you turn this off.");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Make read-only" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT" && c.body === JSON.stringify({ readOnly: true }))).toBe(true));
    await waitFor(() => expect(view.getByRole("switch", { name: "Sage's notes are read-only" }).getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(view.getByRole("switch", { name: "Sage's notes are read-only" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "PUT").length).toBe(2));
    expect(calls.filter((c) => c.method === "PUT")[1]!.body).toBe(JSON.stringify({ readOnly: false }));
  } finally { globalThis.fetch = original; }
});

test("a refusal shows the plain message from Home and leaves the switch where it was", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/notes/admin/vaults")) return Promise.resolve(Response.json(vaults(false)));
    if (init?.method === "PUT") return Promise.resolve(new Response(JSON.stringify({ error: "The read-only marker is a symbolic link, so it was left alone." }), { status: 409 }));
    return Promise.resolve(Response.json({}));
  }) as unknown as typeof fetch;
  try {
    const view = renderWithQueryClient(<NotesFoldersSection />);
    await waitFor(() => view.getByText("Nova"));
    fireEvent.click(view.getByRole("switch", { name: "Household notes are read-only" }));
    const dialog = await waitFor(() => within(document.body).getByRole("alertdialog"));
    expect(dialog.textContent).toContain("Make the household notes read-only?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Make read-only" }));
    await waitFor(() => view.getByText(/symbolic link/));
    expect(view.getByRole("switch", { name: "Household notes are read-only" }).getAttribute("aria-checked")).toBe("false");
  } finally { globalThis.fetch = original; }
});
