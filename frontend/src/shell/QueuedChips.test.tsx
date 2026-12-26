// Q1-QUEUEDCHIP: messages sent while the worker is busy wait as quiet chips above the composer.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueuedChips } from "./QueuedChips";

afterEach(cleanup);
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i + 1}`, text: `message ${i + 1}` }));

describe("QueuedChips", () => {
  test("shows nothing when nothing waits", () => {
    const v = render(<QueuedChips queued={[]} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    expect(v.container.firstChild).toBeNull();
  });
  test("a chip carries the message text and a Queued label", () => {
    const v = render(<QueuedChips queued={items(1)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    expect(v.getByText("message 1")).toBeTruthy();
    expect(v.getByText("Queued")).toBeTruthy();
  });
  test("cancel removes that one chip's message", () => {
    const onCancel = mock((_id: string) => {});
    const v = render(<QueuedChips queued={items(2)} onCancel={onCancel} onSendNow={() => {}} onEdit={() => {}} />);
    fireEvent.click(v.getByRole("button", { name: 'Remove "message 2" from the queue' }));
    expect(onCancel).toHaveBeenCalledWith("q2");
  });
  test("Send now sends that one message", () => {
    const onSendNow = mock((_id: string) => {});
    const v = render(<QueuedChips queued={items(2)} onCancel={() => {}} onSendNow={onSendNow} onEdit={() => {}} />);
    fireEvent.click(v.getAllByRole("button", { name: /send now/i })[0]!);
    expect(onSendNow).toHaveBeenCalledWith("q1");
  });
  test("shows three chips in one column and counts the rest", () => {
    const v = render(<QueuedChips queued={items(5)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    expect(v.getAllByRole("listitem")).toHaveLength(3);
    expect(v.getByText("+2 more")).toBeTruthy();
    expect(v.getByRole("list").className).toContain("flex-col");
    expect(v.queryByText("message 4")).toBeNull();
  });
  test("a long message is one truncated line", () => {
    const v = render(<QueuedChips queued={[{ id: "q1", text: "word ".repeat(60) }]} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    const line = v.getByRole("button", { name: /^Edit/ });
    expect(line.className).toContain("truncate");
  });
});
