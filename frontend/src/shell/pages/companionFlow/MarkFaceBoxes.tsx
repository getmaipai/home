import { i18n } from "@lingui/core";
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Label } from "@maipai/ui/src/ui/label";

export interface FaceBox { x: number; y: number; w: number; h: number }
/** What the person marked, in the starting picture's pixels, in the shape the pack job takes: the mouth box (null when there is no mouth) and one outline per eye. */
export interface FaceMarks { box: [number, number, number, number] | null; eyes: { left: [number, number][]; right: [number, number][] }; no_mouth: boolean }
type Which = "mouth" | "left" | "right";
interface Layout { mouth: FaceBox; left: FaceBox; right: FaceBox }

/** The smallest box the pack maker accepts is 8 pixels each way. */
export const MIN_MARK_PX = 8;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ellipse = (b: FaceBox, n = 12): [number, number][] => Array.from({ length: n }, (_, i) => [Math.round(b.x + b.w / 2 + (b.w / 2) * Math.cos((i / n) * Math.PI * 2)), Math.round(b.y + b.h / 2 + (b.h / 2) * Math.sin((i / n) * Math.PI * 2))]);

/** Keeps a box inside the picture and at least the minimum size. */
export function fitBox(b: FaceBox, width: number, height: number): FaceBox {
  const w = clamp(b.w, MIN_MARK_PX, width), h = clamp(b.h, MIN_MARK_PX, height);
  return { x: clamp(b.x, 0, width - w), y: clamp(b.y, 0, height - h), w, h };
}
/** Eye outlines (the pack job's shape) back to the box that holds them. */
export function boxOfPoints(points: ReadonlyArray<ReadonlyArray<number>>): FaceBox {
  const xs = points.map((p) => p[0]!), ys = points.map((p) => p[1]!), x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

const area = (b: FaceBox) => b.w * b.h;
const overlapArea = (a: FaceBox, b: FaceBox) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** A box counts as tiny when its longer side is under this share of the picture's shorter side (the finder gives 8 to 12 pixel dots when it cannot place a face). */
export const TINY_BOX_SHARE = 0.06;
/** Two boxes count as the same spot when they overlap by more than this share of the smaller one. */
export const SAME_SPOT_SHARE = 0.5;

/**
 * Where the boxes start. The finder's boxes are kept when they are usable; when any is tiny or two overlap by more than half,
 * the boxes start from sensible centred defaults (eyes on the upper third left and right, the mouth on the lower third), sized from the picture, so the person only nudges them.
 */
export function startingBoxes(found: Layout, width: number, height: number): Layout {
  const side = Math.min(width, height), all = [found.mouth, found.left, found.right];
  const tiny = all.some((b) => Math.max(b.w, b.h) < side * TINY_BOX_SHARE);
  const same = [[found.mouth, found.left], [found.mouth, found.right], [found.left, found.right]].some(([a, b]) => overlapArea(a!, b!) > SAME_SPOT_SHARE * Math.min(area(a!), area(b!)));
  if (!tiny && !same) return found;
  const eye = (cx: number): FaceBox => fitBox({ x: cx * width - side * 0.09, y: height * 0.36 - side * 0.06, w: side * 0.18, h: side * 0.12 }, width, height);
  return { left: eye(0.33), right: eye(0.67), mouth: fitBox({ x: width / 2 - side * 0.15, y: height * 0.66, w: side * 0.3, h: side * 0.1 }, width, height) };
}

const label: Record<Which, () => string> = {
  mouth: () => i18n._({ id: "Mouth box. Drag it, or use the arrow keys to move it and Shift with the arrow keys to resize it.", message: "Mouth box. Drag it, or use the arrow keys to move it and Shift with the arrow keys to resize it." }),
  left: () => i18n._({ id: "Left eye box. Drag it, or use the arrow keys to move it and Shift with the arrow keys to resize it.", message: "Left eye box. Drag it, or use the arrow keys to move it and Shift with the arrow keys to resize it." }),
  right: () => i18n._({ id: "Right eye box. Drag it, or use the arrow keys to move it and Shift with the arrow keys to resize it.", message: "Right eye box. Drag it, or use the arrow keys to move it and Shift with the arrow keys to resize it." }),
};
const tag: Record<Which, () => string> = { mouth: () => i18n._({ id: "Mouth", message: "Mouth" }), left: () => i18n._({ id: "Eye", message: "Eye" }), right: () => i18n._({ id: "Eye", message: "Eye" }) };

/**
 * The mark-by-hand screen: the approved picture with one draggable, resizable box on the mouth and one on each eye, pre-filled with the finder's best guess.
 * Move a box by dragging it (mouse or finger) or with the arrow keys; resize it with the round handle on its corner (44 pixels, for a finger) or Shift with the arrow keys.
 * "No mouth" drops the mouth box: the character then speaks with a gentle body pulse.
 */
export function MarkFaceBoxes({ src, alt, size, mouth, left, right, noMouth = false, busy, instruction, skipLabel, onSubmit, onSkip }: {
  src: string; alt: string;
  /** The picture's size in pixels when Home knows it; otherwise the loaded picture's own size is used. */
  size?: { width: number; height: number } | null;
  mouth: FaceBox; left: FaceBox; right: FaceBox; noMouth?: boolean; busy: boolean;
  instruction?: string; skipLabel: string;
  onSubmit: (marks: FaceMarks) => void; onSkip: () => void;
}) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const dims = size ?? natural;
  const [edited, setEdited] = useState<Layout | null>(null);
  const [none, setNone] = useState(noMouth);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ which: Which; mode: "move" | "resize"; x: number; y: number; from: FaceBox } | null>(null);
  const W = dims?.width ?? 0, H = dims?.height ?? 0;
  const layout: Layout = edited ?? (W > 0 ? startingBoxes({ mouth, left, right }, W, H) : { mouth, left, right });

  const set = (which: Which, next: FaceBox) => { if (W > 0) setEdited({ ...layout, [which]: fitBox(next, W, H) }); };
  const begin = (which: Which, mode: "move" | "resize") => (event: ReactPointerEvent<HTMLElement>) => {
    if (busy) return;
    event.stopPropagation();
    drag.current = { which, mode, x: event.clientX, y: event.clientY, from: layout[which] };
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* the move still arrives while the pointer stays over the box */ }
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current, rect = frame.current?.getBoundingClientRect();
    if (!d || !rect || rect.width === 0 || rect.height === 0 || W === 0) return;
    const dx = ((event.clientX - d.x) / rect.width) * W, dy = ((event.clientY - d.y) / rect.height) * H;
    set(d.which, d.mode === "move" ? { ...d.from, x: d.from.x + dx, y: d.from.y + dy } : { ...d.from, w: d.from.w + dx, h: d.from.h + dy });
  };
  const end = (event: ReactPointerEvent<HTMLElement>) => { drag.current = null; try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* already released */ } };
  const key = (which: Which) => (event: KeyboardEvent<HTMLElement>) => {
    if (busy || W === 0) return;
    const step = Math.max(1, Math.round(W / 200)), dir = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[event.key];
    if (!dir) return;
    event.preventDefault();
    const b = layout[which];
    set(which, event.shiftKey ? { ...b, w: b.w + dir[0] * step, h: b.h + dir[1] * step } : { ...b, x: b.x + dir[0] * step, y: b.y + dir[1] * step });
  };
  const submit = () => {
    const m = layout.mouth;
    onSubmit({ box: none ? null : [Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h)], eyes: { left: ellipse(layout.left), right: ellipse(layout.right) }, no_mouth: none });
  };
  const pct = (v: number, of: number) => `${Math.round((v / of) * 10000) / 100}%`;
  const boxes: Which[] = none ? ["left", "right"] : ["mouth", "left", "right"];

  return (
    <div className="flex flex-col gap-3" data-slot="mark-face-boxes">
      <p className="text-body text-foreground">{instruction ?? i18n._({ id: "Drag the boxes onto the mouth and the eyes", message: "Drag the boxes onto the mouth and the eyes" })}</p>
      <div ref={frame} className="relative mx-auto aspect-(--ratio) w-full max-w-md touch-none select-none overflow-visible rounded-md bg-muted" style={{ "--ratio": dims ? `${dims.width} / ${dims.height}` : "1 / 1", "--mark-tag": "12px", "--mark-handle": "44px", "--mark-dot": "12px" } as CSSProperties}>
        <img src={src} alt={alt} draggable={false} className="pointer-events-none size-full object-fill" onLoad={(e) => { const img = e.currentTarget; if (img.naturalWidth > 0) setNatural({ width: img.naturalWidth, height: img.naturalHeight }); }} />
        {dims ? boxes.map((which) => {
          const b = layout[which];
          return (
            // One custom control (drag, arrow keys) with no native element that fits, the same way the picture placement box is built.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
            <div key={which} role="application" aria-label={label[which]()} tabIndex={busy ? -1 : 0} data-mark={which}
              className={`absolute top-(--t) left-(--l) h-(--h) w-(--w) touch-none rounded-sm border-2 before:absolute before:-inset-3 ${which === "mouth" ? "border-primary bg-primary/15" : "border-ring bg-ring/15"} ${busy ? "" : "cursor-grab active:cursor-grabbing"} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
              style={{ "--l": pct(b.x, W), "--t": pct(b.y, H), "--w": pct(b.w, W), "--h": pct(b.h, H) } as CSSProperties}
              onPointerDown={begin(which, "move")} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onKeyDown={key(which)}>
              <span aria-hidden="true" data-tag={which === "mouth" ? "below" : "above"} className={`pointer-events-none absolute left-0 rounded-sm bg-background px-1 text-(length:--mark-tag) leading-none text-foreground ${which === "mouth" ? "top-full mt-0.5" : "bottom-full mb-0.5"}`}>{tag[which]()}</span>
              <span aria-hidden="true" data-handle={which} className="absolute right-0 bottom-0 flex size-(--mark-handle) translate-x-1/2 translate-y-1/2 touch-none items-center justify-center"
                onPointerDown={begin(which, "resize")} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
                <span className="size-(--mark-dot) rounded-full border-2 border-background bg-foreground" />
              </span>
            </div>
          );
        }) : null}
      </div>
      <div className="flex items-center gap-2">
        <Checkbox id="mark-no-mouth" checked={none} disabled={busy} onCheckedChange={(v) => setNone(v === true)} />
        <Label htmlFor="mark-no-mouth">{i18n._({ id: "No mouth", message: "No mouth" })}</Label>
      </div>
      {none ? <p className="text-body text-muted-foreground">{i18n._({ id: "This character will speak with a gentle body pulse instead of a moving mouth.", message: "This character will speak with a gentle body pulse instead of a moving mouth." })}</p> : null}
      <div className="flex flex-wrap gap-3">
        <Button shape="pill" disabled={busy || !dims} onClick={submit}>{i18n._({ id: "Looks right, make it", message: "Looks right, make it" })}</Button>
        <Button variant="outline" shape="pill" disabled={busy} onClick={onSkip}>{skipLabel}</Button>
      </div>
    </div>
  );
}
