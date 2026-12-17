// PERCEPT-38 (docs/design/care-consent-2026-12-17.md): upright then lying and still asks "Are you okay?" once; no answer tells the named carer.
import { expect, test } from "bun:test";
import { ANSWER_WAIT_MS, createPostureCare, STILL_MS, type PostureConfig } from "@/lib/perception/posture";

const config: PostureConfig = { enabled: true, turnedOnByAdultAdmin: true, personId: "person-marlow", consent: { byThemselvesOrGuardian: true, withdrawn: false, carers: ["person-sage"] }, adultCarers: ["person-sage"], deviceMaySeeAndHear: true };
const make = (c: Partial<PostureConfig> = {}) => createPostureCare(() => ({ ...config, ...c }));
function fallThenStill(care: ReturnType<typeof createPostureCare>, start = 0) {
  expect(care.observe("upright", false, start)).toEqual([]);
  expect(care.observe("lying", true, start + 1000)).toEqual([]);
  return care.observe("lying", true, start + 1000 + STILL_MS);
}

test("upright then lying and still asks once; no answer after the question was spoken tells the carers", () => {
  const care = make();
  expect(fallThenStill(care)).toEqual([{ kind: "ask", text: "Are you okay?" }]);
  expect(care.observe("lying", true, 3 * STILL_MS)).toEqual([]);
  expect(care.tick(10 * ANSWER_WAIT_MS)).toEqual([]);
  care.asked(100_000);
  expect(care.tick(100_000 + ANSWER_WAIT_MS - 1)).toEqual([]);
  expect(care.tick(100_000 + ANSWER_WAIT_MS)).toEqual([{ kind: "tell", to: "person-sage", text: "Someone may need help." }]);
  expect(care.tick(100_000 + 3 * ANSWER_WAIT_MS)).toEqual([]);
});

test("only a clear fine from that person ends it; help or no tells at once", () => {
  const care = make();
  fallThenStill(care); care.asked(0);
  expect(care.answer("person-marlow", "unclear", 1)).toEqual([]);
  expect(care.answer("person-nova", "fine", 2)).toEqual([]);
  expect(care.answer("person-marlow", "help", 3)).toHaveLength(1);
  const other = make();
  fallThenStill(other); other.asked(0);
  expect(other.answer("person-marlow", "fine", 1)).toEqual([]);
  expect(other.tick(10 * ANSWER_WAIT_MS)).toEqual([]);
});

test("nothing without every gate", () => {
  for (const c of [{ enabled: false }, { turnedOnByAdultAdmin: false }, { personId: null }, { deviceMaySeeAndHear: false }, { adultCarers: [] },
    { consent: { byThemselvesOrGuardian: false, withdrawn: false, carers: ["person-sage"] } }, { consent: { byThemselvesOrGuardian: true, withdrawn: true, carers: ["person-sage"] } }, { consent: { byThemselvesOrGuardian: true, withdrawn: false, carers: [] } }]) {
    expect(fallThenStill(make(c))).toEqual([]);
  }
});

test("withdrawal drops a waiting question, and lying from the start or while moving asks nothing", () => {
  let now = config;
  const care = createPostureCare(() => now);
  fallThenStill(care); care.asked(0);
  now = { ...config, consent: { ...config.consent, withdrawn: true } };
  expect(care.tick(ANSWER_WAIT_MS)).toEqual([]);
  const lying = make();
  lying.observe("lying", true, 0);
  expect(lying.observe("lying", true, STILL_MS * 2)).toEqual([]);
  const moving = make();
  moving.observe("upright", false, 0); moving.observe("lying", false, 1);
  expect(moving.observe("lying", false, STILL_MS * 2)).toEqual([]);
});

test("with no question waiting, nothing said or marked spoken can alert anyone, and nobody is told twice", () => {
  const quiet = make();
  expect(quiet.answer("person-marlow", "no", 0)).toEqual([]);
  expect(quiet.answer("person-marlow", "help", 1)).toEqual([]);
  quiet.asked(2);
  expect(quiet.tick(10 * ANSWER_WAIT_MS)).toEqual([]);
  const care = make();
  fallThenStill(care); care.asked(0); care.asked(ANSWER_WAIT_MS - 1);
  expect(care.tick(ANSWER_WAIT_MS)).toHaveLength(1);
  expect(care.answer("person-marlow", "help", ANSWER_WAIT_MS + 1)).toEqual([]);
});
