// Q1-QUEUEDCHIP: messages sent while the worker is busy wait as quiet chips above the composer.
import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueuedChips } from "./QueuedChips";

const realMatchMedia = window.matchMedia;
const media = (phone: boolean) => ((query: string) => ({ matches: phone && /max-width/.test(query), media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;

afterEach(() => { cleanup(); window.matchMedia = realMatchMedia; });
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
  test("leaves room between Send now and the X, whose 48px hit area would otherwise cover Send now's edge", () => {
    const v = render(<QueuedChips queued={items(1)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    const send = v.getByRole("button", { name: /send now/i });
    expect(v.getByRole("button", { name: /from the queue/ }).parentElement).toBe(send.parentElement);
    // The 24px X reaches 13px past each side; gap-4 keeps that clear of Send now.
    expect(send.parentElement!.className).toContain("gap-4");
  });
  test("shows three chips in one column and counts the rest", () => {
    const v = render(<QueuedChips queued={items(5)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    expect(v.getAllByRole("listitem")).toHaveLength(3);
    expect(v.getByText("+2 more")).toBeTruthy();
    expect(v.getByRole("list").className).toContain("flex-col");
    expect(v.queryByText("message 4")).toBeNull();
  });
  test("the message text is quiet: supporting size, never larger than the composer's body size, and no heavy pill", () => {
    const v = render(<QueuedChips queued={items(1)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    const words = v.getByRole("button", { name: /^Edit/ });
    expect(words.className).toContain("text-supporting");
    expect(words.className).not.toMatch(/\btext-(body|base|lg|xl)\b/);
    expect(v.getByText("Queued").className).toContain("text-muted-foreground");
    const pill = v.getByRole("listitem");
    expect(pill.className).not.toContain("rounded-full");
    expect(pill.className).not.toMatch(/\bborder\b/);
  });
  test("a long message is one truncated line", () => {
    const v = render(<QueuedChips queued={[{ id: "q1", text: "word ".repeat(60) }]} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    const line = v.getByRole("button", { name: /^Edit/ });
    expect(line.className).toContain("truncate");
  });
  describe("on a phone (M3)", () => {
    const phone = () => { window.matchMedia = media(true); };
    test("Send now and Take back sit behind one More button, so the words get the row", () => {
      phone();
      const v = render(<QueuedChips queued={items(1)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
      expect(v.queryByRole("button", { name: /^send now$/i })).toBeNull();
      expect(v.getByRole("button", { name: /^Edit/ }).className).toContain("line-clamp-2");
      expect(v.getByRole("button", { name: /^Edit/ }).className).not.toContain("truncate");
      expect(v.getByRole("button", { name: /More for "message 1"/ })).toBeTruthy();
    });
    test("the menu sends that message now", async () => {
      phone();
      const onSendNow = mock((_id: string) => {});
      const v = render(<QueuedChips queued={items(2)} onCancel={() => {}} onSendNow={onSendNow} onEdit={() => {}} />);
      fireEvent.pointerDown(v.getByRole("button", { name: /More for "message 1"/ }), { button: 0, ctrlKey: false });
      fireEvent.click(await v.findByRole("menuitem", { name: /send now/i }));
      expect(onSendNow).toHaveBeenCalledWith("q1");
    });
    test("the menu takes that message back (cancel)", async () => {
      phone();
      const onCancel = mock((_id: string) => {});
      const v = render(<QueuedChips queued={items(2)} onCancel={onCancel} onSendNow={() => {}} onEdit={() => {}} />);
      fireEvent.pointerDown(v.getByRole("button", { name: /More for "message 1"/ }), { button: 0, ctrlKey: false });
      fireEvent.click(await v.findByRole("menuitem", { name: /take back/i }));
      expect(onCancel).toHaveBeenCalledWith("q1");
    });
  });
});

describe("QueuedChips at a narrow column", () => {
  // The icon button's invisible hit area reaches past the chip; the kit's queue is a scroller, so it drew a sideways scrollbar.
  test("the chips clip sideways, so no hit area can widen the composer queue", () => {
    const v = render(<QueuedChips queued={items(1)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    expect(v.container.querySelector('[data-slot="queued-chips"]')!.className).toContain("overflow-x-clip");
  });
});

describe("QueuedChips on a phone leaves room for the waiting card (Q1)", () => {
  test("shows one chip and counts the rest, so an approval card above stays reachable", () => {
    window.matchMedia = media(true);
    const v = render(<QueuedChips queued={items(4)} onCancel={() => {}} onSendNow={() => {}} onEdit={() => {}} />);
    expect(v.container.querySelectorAll("li").length).toBe(1);
    expect(v.getByText("message 1")).toBeTruthy();
    expect(v.getByText("+3 more")).toBeTruthy();
  });
});
