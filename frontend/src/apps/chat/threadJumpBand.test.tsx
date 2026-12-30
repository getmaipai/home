import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render } from "@testing-library/react";
import { JUMP_BAND_OFFSET, useJumpBand, useJumpOffset } from "@/apps/chat/threadJumpBand";

afterEach(cleanup);

// M6: the kit's "Jump to latest" pill is drawn at `top: calc(-3.5rem - offset)` of the sticky footer. The footer's top row is reserved for it
// while it shows, so it never sits on transcript content or on the working line.
function pill(hidden: boolean) {
  const button = document.createElement("button");
  button.setAttribute("data-slot", "aui_jump-to-latest");
  button.hidden = hidden;
  document.body.append(button);
  return button;
}

function JumpBand() { return <>{useJumpBand()}</>; }
function Offset() { return <span data-testid="offset">{useJumpOffset()}</span>; }

describe("the jump-to-latest band", () => {
  test("the offset puts the pill's top at the footer's top edge, inside the reserved row", () => {
    // top = -3.5rem (-56px) - offset
    expect(-56 - JUMP_BAND_OFFSET).toBe(0);
  });

  test("a queue that scrolls gets no row, and the pill goes above the footer, off the waiting cards", async () => {
    const button = pill(true);
    const queue = document.createElement("div");
    queue.setAttribute("data-slot", "aui_composer-queue");
    queue.style.maxHeight = "325px";
    Object.defineProperty(queue, "scrollHeight", { configurable: true, value: 670 });
    document.body.append(queue);
    const view = render(<div><JumpBand /><Offset /></div>);
    await act(async () => { button.hidden = false; await new Promise((r) => setTimeout(r, 20)); });
    expect(view.container.querySelector('[data-slot="thread-jump-band"]')).toBeNull();
    expect(view.getByTestId("offset").textContent).toBe("0");
    // A short queue keeps the reserved row.
    await act(async () => { Object.defineProperty(queue, "scrollHeight", { configurable: true, value: 100 }); queue.append(document.createElement("p")); await new Promise((r) => setTimeout(r, 20)); });
    expect(view.container.querySelector('[data-slot="thread-jump-band"]')).not.toBeNull();
    expect(view.getByTestId("offset").textContent).toBe(String(JUMP_BAND_OFFSET));
    button.remove();
    queue.remove();
  });

  test("draws nothing while the pill is hidden, so the footer keeps its height", () => {
    const button = pill(true);
    const view = render(<div data-slot="aui_composer-queue"><JumpBand /></div>);
    expect(view.container.querySelector('[data-slot="thread-jump-band"]')).toBeNull();
    expect(view.container.querySelector('[data-slot="aui_composer-queue"]')).toBeEmptyDOMElement();
    button.remove();
  });

  test("reserves a 44 px row at the footer's top while the pill shows, and gives it back when the pill hides", async () => {
    const button = pill(true);
    const view = render(<div><JumpBand /></div>);
    expect(view.container.querySelector('[data-slot="thread-jump-band"]')).toBeNull();
    await act(async () => { button.hidden = false; await new Promise((r) => setTimeout(r, 20)); });
    const band = view.container.querySelector('[data-slot="thread-jump-band"]');
    expect(band).not.toBeNull();
    expect(band?.className).toContain("h-11");
    expect(band?.getAttribute("aria-hidden")).toBe("true");
    await act(async () => { button.hidden = true; await new Promise((r) => setTimeout(r, 20)); });
    expect(view.container.querySelector('[data-slot="thread-jump-band"]')).toBeNull();
    button.remove();
  });

  test("follow-up chips above the row push the pill down past them, so it never covers a chip", async () => {
    const button = pill(true);
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
    // The band sits 48 px down the footer: a 32 px chip row and the footer's 16 px gap.
    Object.defineProperty(HTMLElement.prototype, "offsetTop", { configurable: true, get(this: HTMLElement) { return this.dataset.slot === "thread-jump-band" ? 48 : 0; } });
    try {
      const view = render(<div><JumpBand /><Offset /></div>);
      await act(async () => { button.hidden = false; await new Promise((r) => setTimeout(r, 20)); });
      expect(view.getByTestId("offset").textContent).toBe(String(JUMP_BAND_OFFSET - 48));
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, "offsetTop", original);
      else delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop;
      button.remove();
    }
  });
});
