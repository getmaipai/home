// PERCEPT-46: a Frigate event becomes at most one gated notice (docs/design/camera-alerts-2026-12-17.md).
import { expect, test } from "bun:test";
import { createFrigateNotices, FRIGATE_NOTICE_TEXT, type FrigateConfig } from "@/lib/perception/frigateEvents";

const config: FrigateConfig = { awayWatch: true, cameras: ["camera-porch"], recipients: [{ id: "person-sage", adult: true }, { id: "person-pippa", adult: false }] };
const MIN = 60_000;
const event = (over: Record<string, unknown> = {}) => ({ type: "new" as const, id: "e1", camera: "camera-porch", label: "person", zones: ["yard"], ...over });

test("a person in a zone while away tells the adults once, in the fixed words", () => {
  const notices = createFrigateNotices();
  expect(notices.observe(event(), config, 0)).toEqual([{ to: "person-sage", text: FRIGATE_NOTICE_TEXT, at: 0 }]);
  expect(FRIGATE_NOTICE_TEXT).toBe("A person was seen at home.");
});

test("nothing when the watch is off, the camera was not added, the label is not a person, or no zone", () => {
  for (const [e, c] of [[event(), { ...config, awayWatch: false }], [event({ camera: "camera-other" }), config], [event({ label: "car" }), config], [event({ label: "dog" }), config], [event({ zones: [] }), config]] as const) {
    expect(createFrigateNotices().observe(e, c, 0)).toEqual([]);
  }
});

test("a repeat is held until the person has been gone for ten minutes", () => {
  const notices = createFrigateNotices();
  expect(notices.observe(event(), config, 0)).toHaveLength(1);
  expect(notices.observe(event({ id: "e2" }), config, MIN)).toEqual([]);
  notices.observe(event({ type: "end" }), config, 2 * MIN);
  notices.observe(event({ type: "end", id: "e2" }), config, 3 * MIN);
  expect(notices.observe(event({ id: "e3" }), config, 9 * MIN)).toEqual([]);
  notices.observe(event({ type: "end", id: "e3" }), config, 10 * MIN);
  expect(notices.observe(event({ id: "e4" }), config, 21 * MIN)).toHaveLength(1);
});

test("a notice carries no camera, zone, label or event id", () => {
  const text = JSON.stringify(createFrigateNotices().observe(event(), config, 0));
  for (const secret of ["camera-porch", "yard", "e1"]) expect(text).not.toContain(secret);
});

test("a car leaving does not hold back the next person", () => {
  const notices = createFrigateNotices();
  notices.observe(event({ id: "car1", label: "car" }), config, 0);
  notices.observe(event({ id: "car1", label: "car", type: "end" }), config, MIN);
  expect(notices.observe(event({ id: "e1" }), config, 2 * MIN)).toHaveLength(1);
});

test("a second person still there keeps the visit open, and a zone reached later is told once", () => {
  const notices = createFrigateNotices();
  expect(notices.observe(event({ zones: [] }), config, 0)).toEqual([]);
  expect(notices.observe(event({ type: "update" }), config, MIN)).toHaveLength(1);
  notices.observe(event({ id: "e2" }), config, 2 * MIN);
  notices.observe(event({ type: "end" }), config, 3 * MIN);
  expect(notices.observe(event({ id: "e3" }), config, 30 * MIN)).toEqual([]);
});
