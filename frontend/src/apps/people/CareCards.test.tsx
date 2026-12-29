import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CareCards } from "@/apps/people/CareCards";

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

function mount(subjects: unknown[], sent: unknown[] = []) {
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "PUT") { sent.push(JSON.parse(String(init.body))); return Response.json({}); }
    return Response.json(subjects);
  }) as typeof fetch;
  return render(<QueryClientProvider client={new QueryClient()}><CareCards /></QueryClientProvider>);
}

test("a card you may write saves one allergy per line and is not shared unless switched on", async () => {
  const sent: unknown[] = [];
  const view = mount([{ id: "ent-biscuit1", name: "Biscuit", kind: "pet", can_edit: true, card: null }], sent);
  fireEvent.click(await view.findByRole("button", { name: "Open Biscuit's emergency card" }));
  fireEvent.change(await view.findByRole("textbox", { name: "Allergies" }), { target: { value: "chicken\n\n bees " } });
  fireEvent.click(view.getByRole("button", { name: "Save card" }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent).toEqual([{ shared: false, allergies: ["chicken", "bees"], conditions: [], medicines: [], contacts: [], clinician: null, notes: null }]);
});

test("a card you may only read has no fields and no save", async () => {
  const view = mount([{ id: "ent-marlow12", name: "Marlow", kind: "person", can_edit: false, card: { allergies: ["peanuts"], conditions: [], medicines: [], contacts: [], clinician: null, notes: null, shared: true } }]);
  fireEvent.click(await view.findByRole("button", { name: "Open Marlow's emergency card" }));
  await view.findByText("peanuts");
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.queryByRole("button", { name: "Save card" })).toBeNull();
});
