import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { AUTO_AMBIGUOUS_LINE, AUTO_NO_FACE_LINE, findMouthAndEyes, findMouthAndEyesWaiting, landmarksFromOps, needsMarking, noMouthFinder, suggestMarks, tightenMouth, type AutoInputDeps } from "./autoInputs";
import { StackError } from "@/lib/stack/errors";

// A drawn frog-like character on a transparent background: green head, two white eyes with dark pupils, a dark curved mouth.
const W = 400, H = 400;
const FROG = { eyeL: { cx: 140, cy: 130, r: 38 }, eyeR: { cx: 260, cy: 130, r: 38 }, mouth: { x: 110, y: 255, w: 180, h: 14 } };
async function frog(opts: { eyes?: boolean; mouth?: boolean; eyeFill?: string } = {}): Promise<Buffer> {
  const eyes = opts.eyes !== false, mouth = opts.mouth !== false;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <ellipse cx="200" cy="200" rx="170" ry="150" fill="#4caf50"/>
    ${eyes ? `<circle cx="${FROG.eyeL.cx}" cy="${FROG.eyeL.cy}" r="${FROG.eyeL.r}" fill="${opts.eyeFill ?? "#fafafa"}"/><circle cx="${FROG.eyeR.cx}" cy="${FROG.eyeR.cy}" r="${FROG.eyeR.r}" fill="${opts.eyeFill ?? "#fafafa"}"/>
    <circle cx="${FROG.eyeL.cx}" cy="${FROG.eyeL.cy + 4}" r="12" fill="#101010"/><circle cx="${FROG.eyeR.cx}" cy="${FROG.eyeR.cy + 4}" r="12" fill="#101010"/>` : ""}
    ${mouth ? `<rect x="${FROG.mouth.x}" y="${FROG.mouth.y}" width="${FROG.mouth.w}" height="${FROG.mouth.h}" rx="7" fill="#1a0a0a"/>` : ""}
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
const mid = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const centre = (pts: { x: number; y: number }[]) => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });

describe("findMouthAndEyes: classical analysis on a drawn frog", () => {
  test("finds both eyes and the mouth with no model", async () => {
    const t0 = performance.now();
    const r = await findMouthAndEyes(await frog(), "stylised", { onVisionDown: "classical" });
    const ms = performance.now() - t0;
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.source).toBe("classical");
    expect(r.eyes.length).toBe(2);
    const [l, rt] = [centre(r.eyes[0]!), centre(r.eyes[1]!)];
    expect(Math.abs(l.x - FROG.eyeL.cx)).toBeLessThan(10); expect(Math.abs(l.y - FROG.eyeL.cy)).toBeLessThan(10);
    expect(Math.abs(rt.x - FROG.eyeR.cx)).toBeLessThan(10);
    const m = mid(r.mouthBox);
    expect(Math.abs(m.x - (FROG.mouth.x + FROG.mouth.w / 2))).toBeLessThan(12); expect(Math.abs(m.y - (FROG.mouth.y + FROG.mouth.h / 2))).toBeLessThan(12);
    expect(r.mouthBox.w).toBeGreaterThan(FROG.mouth.w * 0.8); expect(r.mouthBox.w).toBeLessThan(FROG.mouth.w * 1.3);
    expect(r.confidence).toBeGreaterThan(0.5);
    expect(ms).toBeLessThan(500);
  });
  test("no eyes: reports no_face and says what to do", async () => {
    const r = await findMouthAndEyes(await frog({ eyes: false }), "stylised", { onVisionDown: "classical" });
    expect(r.ok).toBe(false); if (r.ok) return;
    expect(r.code).toBe("no_face"); expect(r.reason).toBe(AUTO_NO_FACE_LINE); expect(r.transient).toBe(false);
  });
  test("eyes but no mouth: no_face, not a guessed box", async () => {
    const r = await findMouthAndEyes(await frog({ mouth: false }), "stylised", { onVisionDown: "classical" });
    expect(r.ok).toBe(false); if (!r.ok) expect(["no_face", "ambiguous"]).toContain(r.code);
  });
  test("an unreadable cutout is bad_picture", async () => {
    const r = await findMouthAndEyes(Buffer.from("not a picture"), "stylised");
    expect(r.ok).toBe(false); if (!r.ok) expect(r.code).toBe("bad_picture");
  });
  test("a fully transparent cutout is bad_picture", async () => {
    const empty = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const r = await findMouthAndEyes(empty, "stylised");
    expect(r.ok).toBe(false); if (!r.ok) expect(r.code).toBe("bad_picture");
  });
});

describe("findMouthAndEyes: vision box for drawn art", () => {
  const good = JSON.stringify({ face_found: true, mouth: { x: 0.275, y: 0.636, w: 0.45, h: 0.04 }, eyes: [{ cx: 0.35, cy: 0.325, rx: 0.095, ry: 0.095 }, { cx: 0.65, cy: 0.325, rx: 0.095, ry: 0.095 }] });
  const withVision = (text: string): AutoInputDeps => ({ vision: async () => ({ kind: "ok", text }) });
  test("a valid answer gives the mouth (cutout pixels), the eyes come from the analysis: source mixed", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", withVision(good));
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.source).toBe("mixed"); expect(r.parts).toEqual({ eyes: "classical", mouth: "vision" });
    expect(Math.abs(r.mouthBox.x - 110)).toBeLessThan(6); expect(Math.abs(r.mouthBox.w - 180)).toBeLessThan(10); expect(r.eyes.length).toBe(2);
  });
  test("eyes the analysis cannot see (coloured, not white) come from vision: source vision", async () => {
    const r = await findMouthAndEyes(await frog({ eyeFill: "#e0a000" }), "stylised", withVision(good));
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.source).toBe("vision"); expect(r.parts).toEqual({ eyes: "vision", mouth: "vision" }); expect(r.mouthBox.x).toBeCloseTo(110, 0); expect(r.mouthBox.w).toBeCloseTo(180, 0);
  });
  test("the request is a JPEG, the prompt and a strict schema", async () => {
    let seen: { jpeg: Buffer; schema: unknown } | null = null;
    await findMouthAndEyes(await frog(), "stylised", { vision: async (jpeg, _p, schema) => { seen = { jpeg, schema }; return { kind: "ok", text: good }; } });
    expect(seen!.jpeg[0]).toBe(0xff); expect((seen!.schema as { strict: boolean }).strict).toBe(true);
  });
  test("face_found false is a clear no_face (no analysis guess)", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", withVision(JSON.stringify({ face_found: false, mouth: { x: 0, y: 0, w: 0, h: 0 }, eyes: [] })));
    expect(r.ok).toBe(false); if (!r.ok) expect(r.code).toBe("no_face");
  });
  test("a box on the background, a mouth above the eyes, or junk falls to the analysis", async () => {
    const onBackground = JSON.stringify({ face_found: true, mouth: { x: 0.01, y: 0.95, w: 0.1, h: 0.03 }, eyes: [{ cx: 0.02, cy: 0.02, rx: 0.02, ry: 0.02 }, { cx: 0.5, cy: 0.02, rx: 0.02, ry: 0.02 }] });
    const above = JSON.stringify({ face_found: true, mouth: { x: 0.3, y: 0.1, w: 0.4, h: 0.04 }, eyes: [{ cx: 0.35, cy: 0.325, rx: 0.09, ry: 0.09 }, { cx: 0.65, cy: 0.325, rx: 0.09, ry: 0.09 }] });
    for (const text of [onBackground, above, "not json", JSON.stringify({ face_found: true })]) {
      const r = await findMouthAndEyes(await frog(), "stylised", { ...withVision(text), onVisionDown: "classical" });
      expect(r.ok).toBe(true); if (r.ok) expect(r.source).toBe("classical");
    }
  });
  test("vision down waits (transient) by default, never fails closed with no sign", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", { vision: async () => ({ kind: "down" }) });
    expect(r.ok).toBe(false); if (!r.ok) { expect(r.transient).toBe(true); expect(r.code).toBe("unavailable"); }
  });
  test("vision down with onVisionDown classical uses the analysis", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", { vision: async () => ({ kind: "down" }), onVisionDown: "classical" });
    expect(r.ok).toBe(true); if (r.ok) expect(r.source).toBe("classical");
  });
  test("an unclear picture with a refusing vision role reports ambiguous or no_face, not a guess", async () => {
    const blank = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><ellipse cx="100" cy="100" rx="80" ry="70" fill="#4caf50"/></svg>`)).png().toBuffer();
    const r = await findMouthAndEyes(blank, "stylised", { vision: async () => ({ kind: "bad" }) });
    expect(r.ok).toBe(false); if (!r.ok) expect(["no_face", "ambiguous"]).toContain(r.code);
  });
});

// The measured failure of the vision role on a real drawn frog: a mouth box too wide (about 1.27x) and eye centres about 40 px too low.
// "Truth" boxes are the mouth with the lip margin the maker expects (a half-height pad above and below), the same convention the analysis uses.
const iou = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), i = w * h;
  return i / (a.w * a.h + b.w * b.h - i);
};
const bounds = (pts: { x: number; y: number }[]) => { const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y), x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; };
const truthMouth = { x: FROG.mouth.x, y: FROG.mouth.y - FROG.mouth.h / 2, w: FROG.mouth.w, h: FROG.mouth.h * 2 };
const truthEye = (e: { cx: number; cy: number; r: number }) => ({ x: e.cx - e.r, y: e.cy - e.r, w: e.r * 2, h: e.r * 2 });
describe("findMouthAndEyes: mixing vision and analysis on a drawn frog", () => {
  const wideAndLow = JSON.stringify({ face_found: true, mouth: { x: 0.12, y: 0.60, w: 0.76, h: 0.10 }, eyes: [{ cx: 0.35, cy: 0.43, rx: 0.095, ry: 0.095 }, { cx: 0.65, cy: 0.43, rx: 0.095, ry: 0.095 }] });
  test("a too-wide mouth and low eyes: classical eyes, a tightened mouth", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", { vision: async () => ({ kind: "ok", text: wideAndLow }) });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.source).toBe("mixed"); expect(r.parts).toEqual({ eyes: "classical", mouth: "vision" });
    expect(iou(bounds(r.eyes[0]!), truthEye(FROG.eyeL))).toBeGreaterThanOrEqual(0.7);
    expect(iou(bounds(r.eyes[1]!), truthEye(FROG.eyeR))).toBeGreaterThanOrEqual(0.7);
    expect(iou(r.mouthBox, truthMouth)).toBeGreaterThanOrEqual(0.6);
    expect(r.mouthBox.w).toBeLessThanOrEqual(2.0 * 120 + 1); // never wider than the ratio to the eye distance
    expect(mid(r.mouthBox).y).toBeGreaterThan(FROG.eyeL.cy + FROG.eyeL.r); // below the eyes
  });
  test("vision down (transient) with the analysis allowed: classical result with a note", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", { vision: async () => ({ kind: "down" }), onVisionDown: "classical" });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.source).toBe("classical"); expect(r.parts).toEqual({ eyes: "classical", mouth: "classical" });
    expect(r.notes?.some((n) => /picture reader/i.test(n))).toBe(true);
  });
  test("face_found false is still no_face, even though the analysis could see a face", async () => {
    const r = await findMouthAndEyes(await frog(), "stylised", { vision: async () => ({ kind: "ok", text: JSON.stringify({ face_found: false, mouth: { x: 0, y: 0, w: 0, h: 0 }, eyes: [] }) }) });
    expect(r.ok).toBe(false); if (!r.ok) { expect(r.code).toBe("no_face"); expect(r.transient).toBe(false); }
  });
  test("a vision mouth off the eye midline or above the eyes is replaced by the analysis mouth", async () => {
    const offCentre = JSON.stringify({ face_found: true, mouth: { x: 0.0, y: 0.64, w: 0.3, h: 0.04 }, eyes: [{ cx: 0.35, cy: 0.325, rx: 0.095, ry: 0.095 }, { cx: 0.65, cy: 0.325, rx: 0.095, ry: 0.095 }] });
    const r = await findMouthAndEyes(await frog(), "stylised", { vision: async () => ({ kind: "ok", text: offCentre }) });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.parts).toEqual({ eyes: "classical", mouth: "classical" }); expect(iou(r.mouthBox, truthMouth)).toBeGreaterThanOrEqual(0.6);
  });
  test("lighter lip corners are included: the dark band is widened to the true mouth extent (no vision)", async () => {
    const base = await frog({ mouth: false });
    const corners = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect x="130" y="255" width="140" height="14" fill="#1a0a0a"/><rect x="110" y="255" width="20" height="14" fill="#70504a"/><rect x="270" y="255" width="20" height="14" fill="#70504a"/></svg>`);
    const img = await sharp(base).composite([{ input: corners }]).png().toBuffer();
    const r = await findMouthAndEyes(img, "stylised", { onVisionDown: "classical" });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.mouthBox.x).toBeLessThanOrEqual(115); expect(r.mouthBox.x + r.mouthBox.w).toBeGreaterThanOrEqual(285);
    expect(iou(r.mouthBox, truthMouth)).toBeGreaterThanOrEqual(0.6);
  });
  test("the pause backoff is the maker's own constants, not a copy", async () => {
    const maker = await import("@/lib/companionPackMaker"), shared = await import("./pauseBackoff"), auto = await import("./autoInputs");
    expect(maker.PACK_PAUSE_BACKOFF_S).toBe(shared.PACK_PAUSE_BACKOFF_S); expect(auto.AUTO_PAUSE_BACKOFF_S).toBe(shared.PACK_PAUSE_BACKOFF_S); expect(auto.AUTO_PAUSE_BUDGET_S).toBe(shared.PACK_PAUSE_BUDGET_S);
  });
});

// The measured numbers of a real felt frog (cutout pixels): hand-marked mouth, eyes, the classical dark band and a vision box about 291 wide.
describe("tightenMouth: the vision box is clamped, the dark band is only a sanity check", () => {
  const ell = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const eyes = [ell(406, 146, 72, 66), ell(548, 146, 78, 66)]; // eye distance 145
  const hand = { x: 400, y: 278, w: 230, h: 45 }, band = { x: 432, y: 284, w: 172, h: 28 }, face = { x: 60, y: 20, w: 900, h: 700 };
  const vision = { x: 372, y: 276, w: 291, h: 45 };
  test("a vision box that is too wide is clamped to the ratio and keeps the real lip corners (IoU >= 0.6, no margin)", () => {
    const m = tightenMouth(vision, eyes, band, face)!;
    expect(m).not.toBeNull();
    expect(iou(m, hand)).toBeGreaterThanOrEqual(0.6);
    expect(m.w).toBeLessThanOrEqual(1.7 * 145 + 0.5); expect(m.w).toBeGreaterThan(band.w); // wider than the dark band, never collapsed to it
    expect(iou(band, hand)).toBeLessThan(0.6); // the classical box alone does not reach it
  });
  test("a vision box far from the eye midline, above the eyes, or off the dark band is rejected (the caller uses the classical box)", () => {
    expect(tightenMouth({ ...vision, x: 40 }, eyes, band, face)).toBeNull();
    expect(tightenMouth({ ...vision, y: 120 }, eyes, band, face)).toBeNull();
    expect(tightenMouth({ ...vision, y: 560, h: 40 }, eyes, band, face)).toBeNull();
  });
  test("a vision box wider than the ratio is clamped, one narrower than it is widened, and the face bottom is respected", () => {
    const wide = tightenMouth({ ...vision, x: 300, w: 480 }, eyes, band, face)!, narrow = tightenMouth({ ...vision, x: 450, w: 60 }, eyes, band, face)!;
    expect(wide.w).toBeCloseTo(1.7 * 145, 5); expect(narrow.w).toBeCloseTo(1.3 * 145, 5);
    const cut = tightenMouth(vision, eyes, band, { ...face, h: 280 })!; // face bottom at y 300
    expect(cut.y + cut.h).toBeLessThanOrEqual(300);
  });
  test("without a band the clamped vision box is used as is", () => { expect(tightenMouth(vision, eyes, null, face)).not.toBeNull(); });
});

describe("findMouthAndEyes: photo landmarks", () => {
  const ring = (cx: number, cy: number, rx: number, ry: number, n = 24) => Array.from({ length: n }, (_, i) => [cx + rx * Math.cos((i / n) * 6.283), cy + ry * Math.sin((i / n) * 6.283)]);
  const marks = { leftEye: ring(140, 130, 30, 14), rightEye: ring(260, 130, 30, 14), outerLips: ring(200, 260, 50, 12) };
  test("eyes and lips from the landmarks", async () => {
    const r = await findMouthAndEyes(await frog(), "photo", { landmarks: async () => ({ kind: "ok", landmarks: marks }) });
    expect(r.ok).toBe(true); if (!r.ok) return;
    expect(r.source).toBe("landmarks"); expect(r.eyes.length).toBe(2); expect(mid(r.mouthBox).x).toBeCloseTo(200, 0); expect(r.mouthBox.w).toBeGreaterThan(100);
  });
  test("the 203-point layout is read when leftEye/rightEye are absent", async () => {
    const points = [...ring(140, 130, 30, 14), ...ring(260, 130, 30, 14), ...Array.from({ length: 155 }, () => [200, 200])];
    const r = await findMouthAndEyes(await frog(), "photo", { landmarks: async () => ({ kind: "ok", landmarks: { points, outerLips: marks.outerLips } }) });
    expect(r.ok).toBe(true);
  });
  test("no landmarks is no_face; a mouth above the eyes is ambiguous; the op down is transient", async () => {
    const none = await findMouthAndEyes(await frog(), "photo", { landmarks: async () => ({ kind: "ok", landmarks: null }) });
    expect(!none.ok && none.code).toBe("no_face");
    const odd = await findMouthAndEyes(await frog(), "photo", { landmarks: async () => ({ kind: "ok", landmarks: { ...marks, outerLips: ring(200, 40, 50, 12) } }) });
    expect(!odd.ok && odd.code).toBe("ambiguous"); expect(!odd.ok && odd.reason).toBe(AUTO_AMBIGUOUS_LINE);
    const down = await findMouthAndEyes(await frog(), "photo", { landmarks: async () => ({ kind: "down" }) });
    expect(!down.ok && down.transient).toBe(true);
  });
});

describe("findMouthAndEyesWaiting", () => {
  test("waits out a transient pause with the 15, 30, 60 backoff, then succeeds", async () => {
    let calls = 0; const slept: number[] = [];
    const deps: AutoInputDeps = { landmarks: async () => (++calls < 3 ? { kind: "down" } : { kind: "ok", landmarks: { leftEye: [[1, 1], [5, 1], [3, 4]].concat([[2, 3]]), rightEye: [[100, 1], [105, 1], [102, 4]], outerLips: [[40, 90], [60, 90], [50, 96]] } }) };
    const r = await findMouthAndEyesWaiting(await frog(), "photo", deps, { sleep: async (ms) => { slept.push(ms); } });
    expect(r.ok).toBe(true); expect(slept).toEqual([15_000, 30_000]);
  });
  test("a pause that outlasts the budget returns the transient failure (the job stops resumable)", async () => {
    const slept: number[] = [];
    const r = await findMouthAndEyesWaiting(await frog(), "photo", { landmarks: async () => ({ kind: "down" }) }, { sleep: async (ms) => { slept.push(ms); } });
    expect(r.ok).toBe(false); if (!r.ok) expect(r.transient).toBe(true);
    expect(slept.reduce((a, b) => a + b, 0)).toBe(600_000);
  });
  test("a definite failure is not retried", async () => {
    let n = 0;
    const r = await findMouthAndEyesWaiting(await frog({ eyes: false }), "stylised", { onVisionDown: "classical" }, { sleep: async () => { n++; } });
    expect(r.ok).toBe(false); expect(n).toBe(0);
  });
});

describe("landmarksFromOps: the Stack saying there is no face is an answer, not an outage", () => {
  const ops = (error: unknown) => ({ talkFrames: async () => { throw error; } }) as never;
  test("a 422 no-face rejection means no landmarks (so the picture is a drawn character), never down", async () => {
    expect(await landmarksFromOps(ops(new StackError("unexpected", "No face was found in this picture. Choose a picture where the face is clear.", { status: 422 })))(Buffer.from([1]))).toEqual({ kind: "ok", landmarks: null });
    expect(await landmarksFromOps(ops(new Error("No face was found in this picture.")))(Buffer.from([1]))).toEqual({ kind: "ok", landmarks: null });
  });
  test("an outage, a timeout or an unreachable Stack is still down (the lookup waits and retries)", async () => {
    for (const error of [new StackError("offline", "The Stack is paused", { status: 503 }), new StackError("timeout", "slow", { status: 504 }), new Error("socket closed")]) expect(await landmarksFromOps(ops(error))(Buffer.from([1]))).toEqual({ kind: "down" });
  });
});

// Mark-by-hand: when nothing can be found for certain the answer is "needs marking" at once, with one vision call at most, and the screen is pre-filled.
describe("fast fallback: needs marking", () => {
  const ambiguous = JSON.stringify({ face_found: true, mouth: { x: 0.3, y: 0.1, w: 0.4, h: 0.04 }, eyes: [{ cx: 0.35, cy: 0.325, rx: 0.09, ry: 0.09 }] });
  const plainBlob = () => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><ellipse cx="150" cy="150" rx="120" ry="110" fill="#4caf50"/></svg>`)).png().toBuffer();
  test("classical finds nothing and vision is ambiguous: one vision call, a needs-marking failure, nothing retried", async () => {
    let calls = 0;
    const deps: AutoInputDeps = { vision: async () => { calls++; return { kind: "ok", text: ambiguous }; } };
    let slept = 0;
    const r = await findMouthAndEyesWaiting(await plainBlob(), "stylised", deps, { sleep: async () => { slept++; } });
    expect(calls).toBe(1); expect(slept).toBe(0);
    expect(r.ok).toBe(false); expect(needsMarking(r)).toBe(true);
  });
  test("a vision box that fails the sanity checks with no dark band is needs-marking, and the classical eyes are kept as the guess", async () => {
    const above = JSON.stringify({ face_found: true, mouth: { x: 0.3, y: 0.1, w: 0.4, h: 0.04 }, eyes: [{ cx: 0.35, cy: 0.325, rx: 0.09, ry: 0.09 }, { cx: 0.65, cy: 0.325, rx: 0.09, ry: 0.09 }] });
    let calls = 0;
    const cutout = await frog({ mouth: false });
    const r = await findMouthAndEyes(cutout, "stylised", { vision: async () => { calls++; return { kind: "ok", text: above }; } });
    expect(calls).toBe(1); expect(needsMarking(r)).toBe(true);
    const s = await suggestMarks(cutout, { vision: async () => ({ kind: "ok", text: above }) });
    expect(s.status).toBe("needs_marking");
    if (s.status === "needs_marking") { expect(s.eyes.length).toBe(2); expect(Math.abs(s.eyes[0]!.x + s.eyes[0]!.w / 2 - FROG.eyeL.cx)).toBeLessThan(8); }
  });
  test("a transient pause and a bad picture are not needs-marking", async () => {
    expect(needsMarking(await findMouthAndEyes(await frog(), "photo", { landmarks: async () => ({ kind: "down" }) }))).toBe(false);
    expect(needsMarking(await findMouthAndEyes(Buffer.from("junk"), "stylised"))).toBe(false);
    expect(needsMarking({ ok: true, mouthBox: { x: 0, y: 0, w: 1, h: 1 }, eyes: [], source: "x", confidence: 1 })).toBe(false);
  });
  test("suggestMarks: a found frog is 'found' with boxes; a plain blob is needs_marking with default boxes inside the picture, and a pause never blocks", async () => {
    const found = await suggestMarks(await frog(), { vision: async () => ({ kind: "down" }) });
    expect(found.status).toBe("found");
    const blob = await suggestMarks(await plainBlob(), { vision: async () => ({ kind: "down" }) });
    expect(blob.status).toBe("needs_marking"); if (blob.status !== "needs_marking") return;
    expect(blob.reason.length).toBeGreaterThan(10); expect(blob.width).toBe(300); expect(blob.height).toBe(300);
    for (const b of [blob.mouthBox, ...blob.eyes]) { expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y).toBeGreaterThanOrEqual(0); expect(b.x + b.w).toBeLessThanOrEqual(300); expect(b.y + b.h).toBeLessThanOrEqual(300); }
    expect(blob.eyes.length).toBe(2); expect(blob.eyes[0]!.x).toBeLessThan(blob.eyes[1]!.x); expect(blob.mouthBox.y).toBeGreaterThan(blob.eyes[0]!.y + blob.eyes[0]!.h);
    expect((await suggestMarks(Buffer.from("junk"))).status).toBe("bad_picture");
  });
  test("noMouthFinder answers at once with a definite no_face, so the speak cue is the body pulse", async () => {
    const r = await noMouthFinder(await frog(), "stylised");
    expect(r.ok).toBe(false); if (!r.ok) { expect(r.code).toBe("no_face"); expect(r.transient).toBe(false); }
  });
});
