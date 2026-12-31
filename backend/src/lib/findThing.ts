import { canonicalPlaceLabel, priorFor } from "@/lib/placeLabels";

export type Geometry = { hfov_deg: number; vfov_deg: number; yaw_min_deg: number; yaw_max_deg: number; pitch_min_deg: number; pitch_max_deg: number };
export type Pose = { yaw_deg: number; pitch_deg: number; body_yaw_deg: number; settled: boolean };
export type Detection = { label: string; score: number; box: [number, number, number, number] };
export type AimRequest = { yaw_deg?: number; pitch_deg?: number; max_deg_per_s: number; hold_s: number };
export type AimResult = { jpeg: Uint8Array; pose: Pose; light?: "dark" | "dim" | "bright" } | { blocked: "held" | "lying" } | { none: true };
export type FindDeps = { /** Set when a named person is searched for; the spoken lines use it. */ name?: string; geometry: Geometry; aim(r: AimRequest): Promise<AimResult>; detect(jpeg: Uint8Array): Promise<Detection[] | { detections: Detection[]; unavailable?: boolean }>; say(line: string): void; shouldStop(): boolean; now(): number; remembered(): number | null; rememberedPitch?(): number | null; hints?(): { heard?: number; near: number[]; away: number[] }; verify?(jpeg: Uint8Array, box: Detection["box"]): Promise<"yes" | "no" | "unsure">; sighted?(s: { bearing_deg: number | null; elevation_deg?: number; looked_deg: number[] }): void };
export type FindOutcome = "found" | "unsure" | "not_found" | "stopped" | "blocked" | "no_picture" | "cannot";
export type FindResult = { outcome: FindOutcome; line: string };

/** The detector's classes (the Stack's Look, COCO). Anything else cannot be searched for in this phase. */
export const DETECTABLE = new Set([
  "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light", "fire hydrant", "stop sign",
  "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella",
  "handbag", "tie", "suitcase", "frisbee", "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard",
  "surfboard", "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
  "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch", "potted plant", "bed", "dining table", "toilet", "tv",
  "laptop", "mouse", "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
  "scissors", "teddy bear", "hair drier", "toothbrush",
]);

const NAMED = /\b(?:(?:turn|look)\s+(?:to|toward|towards|at|for)\s+(?:the|a|an|my|our)|face\s+(?:the|a|an|my|our))\s+([\p{L}][\p{L}'-]*(?:\s+[\p{L}][\p{L}'-]*){0,2})/u;
const TRAILING = new Set(["please", "now", "again", "for", "me"]);
export function parseFindTarget(text: string): string | null {
  const line = text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/gu, " ").trim();
  const words = line.match(NAMED)?.[1]?.split(" ") ?? [];
  while (words.length > 1 && TRAILING.has(words.at(-1)!)) words.pop();
  if (!words.length) return null;
  const label = canonicalPlaceLabel(words.join(" "));
  return label === "television" ? "tv" : label === "sofa" ? "couch" : label || null;
}

/** A search moves faster than a spoken "look left" so a full sweep fits its budget; the robot caps it again. */
const SWEEP_DEG_PER_S = 60;

export function directionOf(box: Detection["box"], pose: Pose, geometry: Geometry): { bearing_deg: number; elevation_deg: number } {
  const cx = (box[0] + box[2]) / 2;
  const cy = (box[1] + box[3]) / 2;
  const offsetRight = Math.atan((cx - 0.5) * 2 * Math.tan(geometry.hfov_deg * Math.PI / 360)) * 180 / Math.PI;
  const offsetDown = Math.atan((cy - 0.5) * 2 * Math.tan(geometry.vfov_deg * Math.PI / 360)) * 180 / Math.PI;
  return { bearing_deg: wrap(pose.yaw_deg - offsetRight), elevation_deg: pose.pitch_deg + offsetDown };
}

function wrap(deg: number): number { return ((deg + 180) % 360 + 360) % 360 - 180; }
function clamp(value: number, min: number, max: number): number { return Math.max(min, Math.min(max, value)); }
function angleDistance(a: number, b: number): number { return Math.abs(wrap(a - b)); }
function spoken(label: string): string { return label === "tv" ? "TV" : label; }
function article(label: string): string { return /^[aeiou]/i.test(label) ? "an" : "a"; }
function spansCircle(centers: number[], hfov: number): boolean {
  if (!centers.length) return false;
  const arcs = centers.map((c) => {
    const start = ((c - hfov / 2) % 360 + 360) % 360;
    const end = start + hfov;
    return end <= 360 ? [[start, end]] : [[start, 360], [0, end - 360]];
  }).flat().sort((a, b) => a[0]! - b[0]!);
  let end = 0;
  if (arcs[0]![0]! > 1e-6) return false;
  for (const arc of arcs) {
    if (arc[0]! > end + 1e-6) return false;
    end = Math.max(end, arc[1]!);
  }
  return end >= 360 - 1e-6;
}

export async function findThing(target: string, deps: FindDeps): Promise<FindResult> {
  const label = canonicalPlaceLabel(target).toLowerCase();
  const prior = priorFor(label);
  let likelyPitch = prior.height === "floor" || prior.height === "low" ? 20 : prior.height === "high" ? -25 : 0;
  const start = deps.now();
  let current: Pose = { yaw_deg: 0, pitch_deg: 0, body_yaw_deg: 0, settled: true };
  let lookingSaid = false;
  let stillSaid = false;
  let emptyPictures = 0;
  const covered: number[] = [];
  const seenYaws: number[] = [];
  let allDark = true;
  let finalBearing: number | null = null;
  let finalElevation: number | undefined;
  let unavailable = false;
  const thing = deps.name ?? `${article(label)} ${spoken(label)}`;

  const stop = async (): Promise<FindResult> => {
    try { await deps.aim({ hold_s: 0, max_deg_per_s: 30 }); } catch { /* best effort final stop */ }
    return { outcome: "stopped", line: "Okay, stopping." };
  };
  const checkStop = (): boolean => deps.shouldStop();
  const finishSight = (outcome: FindOutcome): void => {
    if (["found", "unsure", "not_found"].includes(outcome) && !["person", "dog", "cat"].includes(label)) deps.sighted?.({ bearing_deg: finalBearing, ...(finalElevation === undefined ? {} : { elevation_deg: finalElevation }), looked_deg: [...covered] });
  };
  const sayLooking = (): void => {
    if (!lookingSaid) { deps.say(`Looking for ${deps.name ?? `the ${spoken(label)}`}.`); lookingSaid = true; }
  };
  const waitForPicture = async (request: AimRequest): Promise<{ jpeg: Uint8Array; pose: Pose; light?: "dark" | "dim" | "bright" } | { blocked: "held" | "lying" } | { none: true } | null> => {
    if (checkStop()) return null;
    const holding = request.hold_s === 1800;
    if (!holding && deps.now() - start >= 25000) return { none: true };
    if (!holding && (request.yaw_deg !== undefined || request.pitch_deg !== undefined)) sayLooking();
    if (!holding && !stillSaid && deps.now() - start >= 6000) { deps.say("Still looking."); stillSaid = true; }
    const result = await deps.aim(request);
    if (checkStop()) return null;
    if ("jpeg" in result) current = result.pose;
    return result;
  };
  const look = async (request: AimRequest): Promise<{ outcome?: FindResult; detections: Detection[]; pose?: Pose; jpeg?: Uint8Array; light?: "dark" | "dim" | "bright" }> => {
    let result = await waitForPicture(request);
    if (result === null) return { outcome: await stop(), detections: [] };
    if ("blocked" in result) return { outcome: { outcome: "blocked", line: "Put me down and I'll look." }, detections: [] };
    if ("none" in result) {
      emptyPictures++;
      if (emptyPictures >= 2) return { outcome: { outcome: "no_picture", line: "My camera isn't giving me a picture." }, detections: [] };
      return { detections: [] };
    }
    emptyPictures = 0;
    if (Math.abs(result.pose.pitch_deg - clamp(likelyPitch, deps.geometry.pitch_min_deg, deps.geometry.pitch_max_deg)) <= 5) { covered.push(result.pose.yaw_deg); seenYaws.push(result.pose.yaw_deg); }
    if (result.light !== "dark") allDark = false;
    if (checkStop()) return { outcome: await stop(), detections: [] };
    const detected = await deps.detect(result.jpeg);
    if (checkStop()) return { outcome: await stop(), detections: [] };
    if (Array.isArray(detected)) return { detections: detected, pose: result.pose, jpeg: result.jpeg, light: result.light };
    unavailable ||= detected.unavailable === true;
    return { detections: detected.detections, pose: result.pose, jpeg: result.jpeg, light: result.light };
  };
  const findMatch = (detections: Detection[]) => detections.filter((d) => canonicalPlaceLabel(d.label).toLowerCase() === label && d.score >= 0.3).sort((a, b) => b.score - a.score)[0];
  const finalizeHit = async (initial: Detection, pose: Pose, frame: Uint8Array): Promise<FindResult | null> => {
    let hit = initial;
    let hitPose = pose;
    let hitFrame = frame;
    for (let attempt = 0; attempt < 2; attempt++) {
      const dir = directionOf(hit.box, hitPose, deps.geometry);
      finalBearing = dir.bearing_deg;
      finalElevation = dir.elevation_deg;
      if (angleDistance(dir.bearing_deg, hitPose.yaw_deg) <= 5 && Math.abs(dir.elevation_deg - hitPose.pitch_deg) <= 5) break;
      const yaw = clamp(dir.bearing_deg, deps.geometry.yaw_min_deg, deps.geometry.yaw_max_deg);
      const pitch = clamp(dir.elevation_deg, deps.geometry.pitch_min_deg, deps.geometry.pitch_max_deg);
      const centered = await look({ yaw_deg: yaw, pitch_deg: pitch, max_deg_per_s: 30, hold_s: 30 });
      if (centered.outcome) return centered.outcome;
      const next = findMatch(centered.detections);
      if (!next) { finalBearing = dir.bearing_deg; break; }
      hit = next;
      hitPose = centered.pose!;
      hitFrame = centered.jpeg!;
    }
    const dir = directionOf(hit.box, hitPose, deps.geometry);
    finalBearing = dir.bearing_deg;
    finalElevation = dir.elevation_deg;
    const held = await waitForPicture({ yaw_deg: clamp(dir.bearing_deg, deps.geometry.yaw_min_deg, deps.geometry.yaw_max_deg), pitch_deg: clamp(dir.elevation_deg, deps.geometry.pitch_min_deg, deps.geometry.pitch_max_deg), max_deg_per_s: 30, hold_s: 1800 });
    if (held === null) return stop();
    if ("blocked" in held) return { outcome: "blocked", line: "Put me down and I'll look." };
    if ("none" in held) return { outcome: "no_picture", line: "My camera isn't giving me a picture." };
    current = held.pose;
    let outcome: FindOutcome = hit.score >= 0.5 ? "found" : "unsure";
    if (hit.score < 0.5 && deps.verify) {
      let answer: "yes" | "no" | "unsure" = "unsure";
      try { answer = await deps.verify(hitFrame, hit.box); } catch { answer = "unsure"; }
      if (answer === "no") return null;
      outcome = answer === "yes" ? "found" : "unsure";
    }
    finishSight(outcome);
    return { outcome, line: outcome === "found" ? (deps.name ? `Found ${deps.name}.` : "Found it.") : "I think that's it." };
  };

  // A slow first look must not leave the person in silence.
  const slow = setTimeout(sayLooking, 1000);
  const first = await look({ max_deg_per_s: 30, hold_s: 0 }).finally(() => clearTimeout(slow));
  if (first.outcome) return first.outcome;
  if (unavailable) return { outcome: "cannot", line: `I can't look for ${thing} right now.` };
  const firstHit = findMatch(first.detections);
  if (firstHit) { const result = await finalizeHit(firstHit, first.pose!, first.jpeg!); if (result) return result; }
  const g = deps.geometry;
  const step = g.hfov_deg * 0.9;
  const count = Math.max(1, Math.ceil((g.yaw_max_deg - g.yaw_min_deg) / step));
  const stops = Array.from({ length: count + 1 }, (_, i) => g.yaw_min_deg + (g.yaw_max_deg - g.yaw_min_deg) * i / count);
  const remembered = deps.remembered();
  const rememberedPitch = deps.rememberedPitch?.();
  if (remembered !== null && rememberedPitch !== null && rememberedPitch !== undefined) likelyPitch = rememberedPitch;
  const hints = deps.hints?.() ?? { near: [], away: [] };
  const pitches = remembered !== null && rememberedPitch !== null && rememberedPitch !== undefined ? [rememberedPitch, prior.height === "floor" || prior.height === "low" ? 20 : -25, 0] : prior.height === "floor" ? [20, 0, -25] : prior.height === "low" ? [20, 0, -25] : prior.height === "high" ? [-25, 0, 20] : [0, -25, 20];
  const pitchRows = pitches.map((p) => clamp(p, g.pitch_min_deg, g.pitch_max_deg));
  const ordered: number[] = [];
  if (remembered !== null) ordered.push(clamp(remembered, g.yaw_min_deg, g.yaw_max_deg));
  // Each next stop is the nearest to the last one, so the head sweeps across once instead of swinging from side to side.
  const rest = stops.filter((stopYaw) => !ordered.some((x) => Math.abs(x - stopYaw) < 1e-6));
  let from = ordered.at(-1) ?? current.yaw_deg;
  while (rest.length) {
    const next = rest.reduce((best, stopYaw) => (Math.abs(stopYaw - from) < Math.abs(best - from) ? stopYaw : best));
    rest.splice(rest.indexOf(next), 1);
    ordered.push(next);
    from = next;
  }
  const bearingOrder = (yaw: number): number => {
    if (hints.heard !== undefined && angleDistance(yaw, hints.heard) < g.hfov_deg / 2) return -1000;
    if (hints.near.some((b) => angleDistance(yaw, b) < g.hfov_deg / 2)) return -500;
    if (hints.away.some((b) => angleDistance(yaw, b) < g.hfov_deg / 2)) return 500;
    return 0;
  };
  const rememberedStop = remembered === null ? null : clamp(remembered, g.yaw_min_deg, g.yaw_max_deg);
  const reordered = [...ordered].sort((a, b) => (rememberedStop !== null && Math.abs(a - rememberedStop) < 1e-6 ? -1 : rememberedStop !== null && Math.abs(b - rememberedStop) < 1e-6 ? 1 : 0) || bearingOrder(a) - bearingOrder(b) || Math.abs(a - current.yaw_deg) - Math.abs(b - current.yaw_deg));
  let lastNoneStop: number | null = null;
  for (const yaw of reordered) {
    if (checkStop()) return stop();
    if (deps.now() - start >= 25000) break;
    const result = await look({ yaw_deg: yaw, pitch_deg: pitchRows[0], max_deg_per_s: SWEEP_DEG_PER_S, hold_s: 30 });
    if (result.outcome) return result.outcome;
    if (unavailable) return { outcome: "cannot", line: `I can't look for ${thing} right now.` };
    if (!result.pose) { lastNoneStop = yaw; continue; }
    const hit = findMatch(result.detections);
    if (hit) { const found = await finalizeHit(hit, result.pose, result.jpeg!); if (found) return found; }
    if (lastNoneStop !== null) {
      const retry = await look({ yaw_deg: lastNoneStop, pitch_deg: pitchRows[0], max_deg_per_s: SWEEP_DEG_PER_S, hold_s: 30 });
      lastNoneStop = null;
      if (retry.outcome) return retry.outcome;
      if (unavailable) return { outcome: "cannot", line: `I can't look for ${thing} right now.` };
      const retryHit = retry.pose && findMatch(retry.detections);
      if (retryHit) { const found = await finalizeHit(retryHit, retry.pose!, retry.jpeg!); if (found) return found; }
    }
  }
  for (const pitch of pitchRows.slice(1)) for (const yaw of reordered) {
    if (checkStop()) return stop();
    if (deps.now() - start >= 25000) break;
    const result = await look({ yaw_deg: yaw, pitch_deg: pitch, max_deg_per_s: SWEEP_DEG_PER_S, hold_s: 30 });
    if (result.outcome) return result.outcome;
    if (unavailable) return { outcome: "cannot", line: `I can't look for ${thing} right now.` };
    const hit = result.pose && findMatch(result.detections);
    if (hit) { const found = await finalizeHit(hit, result.pose!, result.jpeg!); if (found) return found; }
  }
  if (lastNoneStop !== null && deps.now() < start + 25000) {
    const retry = await look({ yaw_deg: lastNoneStop, pitch_deg: pitchRows[0], max_deg_per_s: SWEEP_DEG_PER_S, hold_s: 30 });
    if (retry.outcome) return retry.outcome;
    if (unavailable) return { outcome: "cannot", line: `I can't look for ${thing} right now.` };
    const hit = retry.pose && findMatch(retry.detections);
    if (hit) { const found = await finalizeHit(hit, retry.pose!, retry.jpeg!); if (found) return found; }
  }
  const full = spansCircle(covered, g.hfov_deg);
  const line = unavailable ? `I can't look for ${thing} right now.` : full ? `I looked all the way around and didn't see ${thing}.` : `I didn't see ${thing} in front of me. I couldn't check behind me.`;
  const result: FindResult = allDark ? { outcome: "not_found", line: "It's too dark for me to see." } : { outcome: "not_found", line };
  finishSight("not_found");
  return result;
}

/** "find Oliver", "look for Oliver", "where is Oliver": the named person, when the line asks for one of these names and nothing else. */
export function parsePersonSearch<T extends { name: string }>(text: string, people: readonly T[]): T | null {
  const line = text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (/\b(stop|never|don't|dont|do not)\b/u.test(line)) return null;
  const asked = line.match(/\b(?:find|look for|search for|where is|where's) (.+?)(?: (?:please|now|for me|again))*$/u)?.[1];
  if (!asked) return null;
  const full = people.find((person) => person.name.toLowerCase() === asked);
  if (full) return full;
  const first = people.filter((person) => person.name.toLowerCase().split(" ")[0] === asked);
  return first.length === 1 ? first[0]! : null;
}
