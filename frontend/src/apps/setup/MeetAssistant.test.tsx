import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MeetAssistant } from "@/apps/setup/MeetAssistant";

const original = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = original; });

test("leaving the field saves the trimmed name for the signed-in person", async () => {
  const sent: unknown[] = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)));
    return Promise.resolve(Response.json(String(input).includes("/api/auth/me") ? { id: "person-1" } : {}));
  }) as unknown as typeof fetch;
  const view = render(<MeetAssistant />);
  const field = view.getByLabelText(/Meet your assistant/);
  fireEvent.change(field, { target: { value: "  Nova " } });
  fireEvent.blur(field);
  await waitFor(() => expect(view.getByText("Saved")).toBeTruthy());
  expect(sent[0]).toMatchObject({ scope: "person:person-1", key: "persona.assistant_name", value: "Nova" });
});
