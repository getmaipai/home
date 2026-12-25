import { afterEach, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MarkFaceBoxes, boxOfPoints, fitBox, startingBoxes, type FaceMarks } from "@/shell/pages/companionFlow/MarkFaceBoxes";

afterEach(cleanup);
const SIZE = { width: 400, height: 400 };
// The picture is shown 200 screen pixels wide (a phone), so one screen pixel is two picture pixels.
const SHOWN = 200;

function open(extra: { noMouth?: boolean; busy?: boolean } = {}) {
  const submitted: FaceMarks[] = []; const skipped = mock(() => {});
  const view = render(<MarkFaceBoxes src="/p.png" alt="the picture" size={SIZE} mouth={{ x: 110, y: 250, w: 180, h: 24 }} left={{ x: 100, y: 90, w: 80, h: 80 }} right={{ x: 220, y: 90, w: 80, h: 80 }} noMouth={extra.noMouth ?? false} busy={extra.busy ?? false} skipLabel="Skip" onSubmit={(m) => submitted.push(m)} onSkip={skipped} />);
  const frame = view.container.querySelector("[data-slot='mark-face-boxes'] > div") as HTMLElement;
  frame.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: SHOWN, bottom: SHOWN, width: SHOWN, height: SHOWN, toJSON: () => ({}) });
  const box = (n: string) => view.container.querySelector(`[data-mark='${n}']`) as HTMLElement;
  const handle = (n: string) => view.container.querySelector(`[data-handle='${n}']`) as HTMLElement;
  const go = () => fireEvent.click(view.getByRole("button", { name: "Looks right, make it" }));
  return { view, submitted, skipped, box, handle, go };
}

test("renders the instruction, the picture, three named boxes, No mouth, the make button and Skip", () => {
  const { view, box } = open();
  view.getByText("Drag the boxes onto the mouth and the eyes");
  expect(view.getByAltText("the picture")).toBeTruthy();
  expect(view.getByLabelText(/^Mouth box/)).toBe(box("mouth")); view.getByLabelText(/^Left eye box/); view.getByLabelText(/^Right eye box/);
  expect(box("mouth").style.getPropertyValue("--l")).toBe("27.5%"); expect(box("mouth").style.getPropertyValue("--w")).toBe("45%");
  view.getByRole("checkbox", { name: "No mouth" }); view.getByRole("button", { name: "Looks right, make it" }); view.getByRole("button", { name: "Skip" });
});

test("the arrow keys nudge a box and Shift with the arrows resizes it, always inside the picture", () => {
  const { box, go, submitted } = open();
  fireEvent.keyDown(box("mouth"), { key: "ArrowRight" }); fireEvent.keyDown(box("mouth"), { key: "ArrowDown" });
  fireEvent.keyDown(box("mouth"), { key: "ArrowRight", shiftKey: true }); fireEvent.keyDown(box("mouth"), { key: "ArrowDown", shiftKey: true }); fireEvent.keyDown(box("mouth"), { key: "ArrowDown", shiftKey: true });
  fireEvent.keyDown(box("left"), { key: "ArrowLeft" }); // step is 2 pixels at 400 wide
  go();
  expect(submitted[0]!.box).toEqual([112, 252, 182, 28]);
  expect(Math.min(...submitted[0]!.eyes.left.map((p) => p[0]!))).toBe(98);
  // against the edge: clamped, not lost
  for (let i = 0; i < 300; i++) fireEvent.keyDown(box("left"), { key: "ArrowLeft" });
  go();
  expect(Math.min(...submitted[1]!.eyes.left.map((p) => p[0]!))).toBe(0);
});

test("a finger or mouse drag on a box moves it by the distance dragged, in picture pixels", () => {
  const { box, go, submitted } = open();
  fireEvent.pointerDown(box("mouth"), { clientX: 100, clientY: 130, pointerId: 1 });
  fireEvent.pointerMove(box("mouth"), { clientX: 110, clientY: 120, pointerId: 1 });
  fireEvent.pointerUp(box("mouth"), { clientX: 110, clientY: 120, pointerId: 1 });
  go();
  expect(submitted[0]!.box).toEqual([130, 230, 180, 24]); // 10 screen px right = 20 picture px; 10 up = 20 up
  // a move after the finger lifted changes nothing
  fireEvent.pointerMove(box("mouth"), { clientX: 190, clientY: 190, pointerId: 1 }); go();
  expect(submitted[1]!.box).toEqual([130, 230, 180, 24]);
});

test("the round handle on a corner resizes; it is 44 pixels so a finger can hold it, and a box can not shrink below 8 pixels", () => {
  const { handle, go, submitted } = open();
  expect(handle("mouth").className).toContain("size-(--mark-handle)"); // 2.75rem, 44 pixels
  fireEvent.pointerDown(handle("mouth"), { clientX: 145, clientY: 137, pointerId: 2 });
  fireEvent.pointerMove(handle("mouth"), { clientX: 155, clientY: 142, pointerId: 2 });
  fireEvent.pointerUp(handle("mouth"), { pointerId: 2 });
  go();
  expect(submitted[0]!.box).toEqual([110, 250, 200, 34]);
  fireEvent.pointerDown(handle("right"), { clientX: 150, clientY: 85, pointerId: 3 });
  fireEvent.pointerMove(handle("right"), { clientX: -500, clientY: -500, pointerId: 3 });
  fireEvent.pointerUp(handle("right"), { pointerId: 3 });
  go();
  const right = submitted[1]!.eyes.right, w = Math.max(...right.map((p) => p[0]!)) - Math.min(...right.map((p) => p[0]!));
  expect(w).toBe(8);
});

test("No mouth hides the mouth box and sends no box with the flag; the eyes still go", () => {
  const { view, go, submitted } = open();
  fireEvent.click(view.getByRole("checkbox", { name: "No mouth" }));
  expect(view.queryByLabelText(/^Mouth box/)).toBeNull();
  go();
  expect(submitted[0]).toMatchObject({ box: null, no_mouth: true }); expect(submitted[0]!.eyes.left.length).toBe(12);
  fireEvent.click(view.getByRole("checkbox", { name: "No mouth" })); go();
  expect(submitted[1]!.no_mouth).toBe(false); expect(submitted[1]!.box).toEqual([110, 250, 180, 24]);
});

test("it can start on No mouth, Skip calls back, and a busy screen ignores keys, drags and the buttons", () => {
  const first = open({ noMouth: true });
  expect(first.view.queryByLabelText(/^Mouth box/)).toBeNull();
  fireEvent.click(first.view.getByRole("button", { name: "Skip" })); expect(first.skipped).toHaveBeenCalledTimes(1);
  cleanup();
  const busy = open({ busy: true });
  fireEvent.keyDown(busy.box("mouth"), { key: "ArrowRight" });
  fireEvent.pointerDown(busy.box("mouth"), { clientX: 1, clientY: 1, pointerId: 1 }); fireEvent.pointerMove(busy.box("mouth"), { clientX: 90, clientY: 90, pointerId: 1 });
  expect((busy.view.getByRole("button", { name: "Looks right, make it" }) as HTMLButtonElement).disabled).toBe(true);
  expect((busy.view.getByRole("button", { name: "Skip" }) as HTMLButtonElement).disabled).toBe(true);
  expect(busy.box("mouth").style.getPropertyValue("--l")).toBe("27.5%");
});

test("fitBox keeps a box inside the picture at 8 pixels or more, and boxOfPoints reads the box an outline holds", () => {
  expect(fitBox({ x: -5, y: 395, w: 3, h: 50 }, 400, 400)).toEqual({ x: 0, y: 350, w: 8, h: 50 });
  expect(fitBox({ x: 390, y: 0, w: 50, h: 50 }, 400, 400)).toEqual({ x: 350, y: 0, w: 50, h: 50 });
  expect(boxOfPoints([[10, 20], [30, 25], [20, 50]])).toEqual({ x: 10, y: 20, w: 20, h: 30 });
});

const TINY = { mouth: { x: 100, y: 300, w: 8, h: 15.6 }, left: { x: 100, y: 290, w: 12, h: 12 }, right: { x: 101, y: 291, w: 12, h: 12 } };
const overlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("startingBoxes keeps the finder's boxes when they are sensible", () => {
  const good = { mouth: { x: 110, y: 250, w: 180, h: 24 }, left: { x: 100, y: 90, w: 80, h: 80 }, right: { x: 220, y: 90, w: 80, h: 80 } };
  expect(startingBoxes(good, 400, 400)).toEqual(good);
});

test("startingBoxes replaces tiny boxes (under 6 percent of the picture side) with centred defaults: eyes at the upper third, mouth lower, none overlapping", () => {
  const d = startingBoxes(TINY, 1000, 1000);
  expect(d.left.x + d.left.w / 2).toBeLessThan(500); expect(d.right.x + d.right.w / 2).toBeGreaterThan(500);
  expect(d.left.y + d.left.h / 2).toBeLessThan(400); expect(d.mouth.y).toBeGreaterThan(600);
  for (const b of [d.mouth, d.left, d.right]) { expect(b.w).toBeGreaterThanOrEqual(60); expect(b.h).toBeGreaterThanOrEqual(60 * 0.5); expect(b.x).toBeGreaterThanOrEqual(0); expect(b.x + b.w).toBeLessThanOrEqual(1000); expect(b.y + b.h).toBeLessThanOrEqual(1000); }
  expect(overlap(d.left, d.right) || overlap(d.left, d.mouth) || overlap(d.right, d.mouth)).toBe(false);
});

test("startingBoxes replaces boxes that overlap by more than half even when they are not tiny", () => {
  const same = { x: 100, y: 100, w: 100, h: 60 };
  const d = startingBoxes({ mouth: same, left: same, right: { x: 105, y: 100, w: 100, h: 60 } }, 400, 400);
  expect(overlap(d.left, d.mouth) || overlap(d.left, d.right) || overlap(d.right, d.mouth)).toBe(false);
});

test("the screen starts from the defaults for tiny finder boxes, puts the mouth label below its box and the eye labels above theirs, and keeps 44 pixel handles", () => {
  const view = render(<MarkFaceBoxes src="/p.png" alt="p" size={{ width: 400, height: 400 }} {...TINY} busy={false} skipLabel="Skip" onSubmit={() => {}} onSkip={() => {}} />);
  const q = (n: string) => view.container.querySelector(`[data-mark='${n}']`) as HTMLElement;
  expect(Number.parseFloat(q("left").style.getPropertyValue("--w"))).toBeGreaterThan(8);
  const tagOf = (n: string) => q(n).querySelector("[data-tag]") as HTMLElement;
  expect(tagOf("mouth").getAttribute("data-tag")).toBe("below"); expect(tagOf("left").getAttribute("data-tag")).toBe("above"); expect(tagOf("right").getAttribute("data-tag")).toBe("above");
  for (const n of ["mouth", "left", "right"]) { expect((view.container.querySelector(`[data-handle='${n}']`) as HTMLElement).className).toContain("size-(--mark-handle)"); expect(q(n).className).toContain("before:-inset-3"); }
  const l = q("left"), r = q("right"), lx = Number.parseFloat(l.style.getPropertyValue("--l")), rx = Number.parseFloat(r.style.getPropertyValue("--l")), lw = Number.parseFloat(l.style.getPropertyValue("--w"));
  expect(rx).toBeGreaterThan(lx + lw);
});

test("labels and handles keep a fixed pixel size so large text never grows them over the face", () => {
  const { box, handle } = open();
  const frame = box("mouth").parentElement as HTMLElement;
  expect(frame.style.getPropertyValue("--mark-tag")).toBe("12px"); expect(frame.style.getPropertyValue("--mark-handle")).toBe("44px");
  for (const n of ["mouth", "left", "right"]) {
    const tagClass = (box(n).querySelector("[data-tag]") as HTMLElement).className;
    expect(tagClass).toContain("text-(length:--mark-tag)"); expect(tagClass).toContain("leading-none");
    expect(tagClass).not.toContain("-top-5");
    const handleClass = handle(n).className;
    expect(handleClass).toContain("size-(--mark-handle)"); expect(handleClass).not.toContain("size-11");
    expect((handle(n).firstElementChild as HTMLElement).className).toContain("size-(--mark-dot)");
  }
});
