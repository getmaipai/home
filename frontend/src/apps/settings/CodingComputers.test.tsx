import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { CodingComputers } from "@/apps/settings/CodingComputers";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });
const computer = { id: "pcabcdef1", name: "Studio", platform: "macos", online: true, folders: [], ceiling: "folders", hub_host: false, person_id: "p-nova" };

describe("renaming a computer", () => {
  test("Rename asks for the new name and saves it; another person's computer offers no Rename", async () => {
    let name = "Studio";
    const patched: unknown[] = [];
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH") { const body = JSON.parse(String(init.body)); patched.push([String(input), body]); name = body.name; return Promise.resolve(Response.json({ ok: true })); }
      return Promise.resolve(Response.json([{ ...computer, name }]));
    }) as unknown as typeof fetch;
    const view = renderWithQueryClient(<CodingComputers personId="p-nova" canPair={false} admin={false} />);
    fireEvent.click(await view.findByRole("button", { name: "Rename" }));
    const dialog = within(await view.findByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox", { name: "Computer name" }), { target: { value: "  Office Mac " } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(view.queryByText("Office Mac")).toBeTruthy());
    expect(patched).toEqual([["/api/code/computers/pcabcdef1", { name: "Office Mac" }]]);
    cleanup();
    const other = renderWithQueryClient(<CodingComputers personId="p-sage" canPair={false} admin={false} />);
    await other.findByText("Office Mac");
    expect(other.queryByRole("button", { name: "Rename" })).toBeNull();
  });
});
