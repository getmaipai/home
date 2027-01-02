// Add to project and Send to agent do what they say, and say it only after the hub did it.
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { CompanionPicture } from "./codeThreadParts";
import { toThreadMessages } from "./CodeThread";

afterEach(() => cleanup());

test("a picture says Added only once the hub has added it", async () => {
  let done: (() => void) | null = null;
  const view = render(<CompanionPicture src="/x.webp" alt="A sketch" onAdd={() => new Promise<void>((r) => { done = r; })} />);
  fireEvent.click(view.getByText("Add to project"));
  expect(view.queryByText("Added to project")).toBeNull();
  done!();
  await waitFor(() => expect(view.getByText("Added to project")).toBeTruthy());
});

test("a refused add says why and can be tried again", async () => {
  const view = render(<CompanionPicture src="/x.webp" alt="A sketch" onAdd={() => Promise.reject(new Error("no"))} />);
  fireEvent.click(view.getByText("Add to project"));
  await waitFor(() => expect(view.getByRole("alert").textContent).toContain("Try again"));
  expect(view.getByText("Add to project").closest("button")!.disabled).toBe(false);
});

test("a button with nothing behind it is not drawn", () => {
  const view = render(<CompanionPicture src="/x.webp" alt="A sketch" />);
  expect(view.queryByRole("button")).toBeNull();
});

test("a companion's picture carries the message and part the hub needs", () => {
  const messages = [{ id: "cmsg-a", seq: 1, role: "agent", created_at: "2027-01-02T00:00:00.000Z", parts: [{ type: "image", src: "/x.webp", alt: "A sketch", action: "add_to_project", author: { kind: "companion", id: "clover" } }] }];
  const out = toThreadMessages(messages as never, {} as never);
  const part = (out[0]!.content as unknown as { args: Record<string, unknown> }[])[0]!;
  expect(part.args).toMatchObject({ message_id: "cmsg-a", part_index: 0, action: "add_to_project" });
});
