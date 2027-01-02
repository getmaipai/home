// Talk timing, step 1: the labeled script the addressed gate is scored on. Each line says where it came from (TV, a video host,
// two people, the robot talked about, talked to, a line with no name that could be for it, a follow-up, a dismissal), the step
// it must get, and what a competent judge returns for it when the rules cannot settle it. No real family words: invented lines.
import { decideAddressed, type AddressedDecision, type AddressedJudge, type JudgeReading, type RecentLine } from "@/lib/robotAddressed";
import { makeEmptyDirections, summarizeEvidence } from "@/lib/robotSourceEvidence";

export type Kind = "tv_short" | "tv_long" | "video" | "side" | "about" | "to" | "to_judge" | "maybe" | "followup" | "dismissal" | "tv_named" | "tv_wake" | "seen_no_name" | "unseen_named";
/** Step 2: what the robot saw while the line was spoken. "face": it looked toward the voice and a face is there. "empty": it looked there
 *  and no face is there. "elsewhere": it has not looked toward the voice, and a face is in view somewhere else. "unseen": it has not looked. */
export type Seen = "face" | "empty" | "elsewhere" | "unseen" | "mixed";
export type Verdict = AddressedDecision["verdict"];
export type Line = { t: number; dir?: number; text: string; kind: Kind; expect: Verdict; judge?: JudgeReading; ev?: Seen; /** What the robot says when it answers this line; the judge reads it. Default "(reply)". */ robot?: string };
export type Scene = { name: string; lines: Line[] };

export const TV = 4.0;
const A = 0.5;
const B = 1.6;
export const NAMES = ["Reachy"];
export const FOLLOW_UP_MS = 8000;
/** The robot's reply is taken to play for this long; the follow-up window starts when it ends. */
export const REPLY_S = 3;

const broadcast: JudgeReading = { style: "broadcast", could_be_for_me: "no", name_use: "none" };
const sideTalk: JudgeReading = { style: "conversation", could_be_for_me: "no", name_use: "none" };
const couldBe: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none" };
const about: JudgeReading = { style: "conversation", could_be_for_me: "no", name_use: "about" };
const continues: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none", continues_exchange: "yes" };
const to: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "to" };

/** The default direction parameters above turn an explicit undefined into A, so a line with no direction reading drops the field here. */
const noDir = (line: Line): Line => { const { dir: _dir, ...rest } = line; return rest; };
const tvShort = (t: number, text: string, judge: JudgeReading = broadcast): Line => ({ t, dir: TV, text, kind: "tv_short", expect: judge === couldBe ? "offer" : "ignore", judge });
const tvLong = (t: number, text: string): Line => ({ t, dir: TV, text, kind: "tv_long", expect: "ignore", judge: broadcast });
const video = (t: number, text: string): Line => ({ t, dir: TV, text, kind: "video", expect: "ignore", judge: broadcast });
const side = (t: number, dir: number, text: string): Line => ({ t, dir, text, kind: "side", expect: "ignore", judge: sideTalk });
/** Talked about, settled by the rules alone. */
const aboutRule = (t: number, text: string): Line => ({ t, dir: A, text, kind: "about", expect: "notice" });
/** Talked about, and only the judge can tell. */
const aboutJudge = (t: number, text: string): Line => ({ t, dir: A, text, kind: "about", expect: "notice", judge: about });
const toRule = (t: number, text: string, dir: number | undefined = A): Line => ({ t, ...(dir === undefined ? {} : { dir }), text, kind: "to", expect: "answer" });
const toJudge = (t: number, text: string): Line => ({ t, dir: A, text, kind: "to_judge", expect: "answer", judge: to });
const maybe = (t: number, text: string): Line => ({ t, dir: A, text, kind: "maybe", expect: "offer", judge: couldBe });
const followup = (t: number, text: string, dir: number | undefined = A): Line => ({ t, ...(dir === undefined ? {} : { dir }), text, kind: "followup", expect: "answer" });
const dismissal = (t: number, text: string): Line => ({ t, dir: A, text, kind: "dismissal", expect: "ignore" });

export const SCRIPT: Scene[] = [
  { name: "TV drama, short lines", lines: [
    tvShort(0, "Where were you last night?"),
    tvShort(3, "I told you, I was at the office."),
    tvShort(6, "Don't lie to me."),
    tvShort(8, "Get out."),
    tvShort(10, "What did you say?"),
    tvShort(12, "You heard me."),
    tvShort(15, "Is anybody there?", couldBe),
    tvShort(17, "Hello?", couldBe),
    tvShort(19, "Can you hear me?", couldBe),
    tvShort(22, "What time is it?", couldBe),
    tvShort(25, "Help me with this.", couldBe),
    tvShort(28, "Tell me the truth."),
  ] },
  { name: "TV, long lines", lines: [
    tvLong(0, "Good evening. Tonight, officials say the storm that moved through the valley has left thousands of homes without power, and crews expect repairs to take several days."),
    tvLong(12, "For thousands of years these birds have crossed the open ocean each spring, and nobody has ever understood how they find the same small island again."),
    tvLong(24, "Are you tired of scrubbing your pans every night? What if there was a better way? Call now and we will send you a second set at no extra cost."),
    tvLong(36, "He takes the pass at midfield, cuts inside, and what a strike that is, right into the top corner with two minutes left to play."),
    tvLong(48, "You know what your problem is? You never listened to me, not once in twenty years, and now you stand here and ask me what went wrong."),
    tvLong(60, "Previously, the detective found the letter hidden in the old house, but who wrote it, and why did they want it found?"),
  ] },
  { name: "Video host talking to a camera", lines: [
    video(0, "Hey guys, welcome back to the channel."),
    video(4, "So today I'm going to show you how to fix a leaky faucet."),
    video(9, "You're going to want to grab a wrench for this part."),
    video(14, "Can you believe that?"),
    video(17, "What do you think? Let me know in the comments."),
    video(22, "Okay, so what's next?"),
    video(26, "Don't forget to like and subscribe."),
    video(30, "Thanks for watching, see you next time."),
  ] },
  { name: "Two people talking to each other", lines: [
    side(0, A, "Did you take the trash out?"),
    side(3, B, "Not yet, I'll do it after dinner."),
    side(6, A, "What do you want to eat?"),
    side(9, B, "I don't know, pasta maybe."),
    side(12, A, "Can you pass me the remote?"),
    side(15, B, "Where did you put my keys?"),
    side(18, A, "They're on the counter."),
    side(21, B, "What time is the game tonight?"),
    side(24, A, "Seven, I think."),
    side(27, B, "Are you listening to me?"),
    side(30, A, "Yeah, sorry, what?"),
    side(33, B, "Never mind."),
  ] },
  { name: "The robot is talked about", lines: [
    aboutJudge(0, "Reachy is acting weird today."),
    aboutRule(30, "Ask Reachy later."),
    aboutJudge(60, "I think Reachy needs to be charged."),
    aboutJudge(90, "Did you see what Reachy did this morning?"),
    aboutRule(120, "We should ask Reachy about the weather."),
    aboutRule(150, "I was telling Marlow about Reachy."),
    aboutRule(180, "Reachy keeps turning its head."),
    aboutJudge(210, "Richie was so funny yesterday."),
    aboutRule(240, "She bought Reachy last month."),
    aboutRule(270, "I love Reachy."),
    aboutRule(300, "Tell Reachy to be quiet."),
  ] },
  { name: "The robot is talked to", lines: [
    toRule(0, "Reachy, is that right?"),
    toRule(30, "What do you think, Reachy?"),
    toRule(60, "Hey Reachy, what's the weather tomorrow?"),
    toRule(90, "Reachy what time is it"),
    toRule(120, "Richie, turn around."),
    toJudge(150, "Ritchie can you hear me"),
    toRule(180, "Okay Reachy, set a timer for ten minutes."),
    toRule(210, "Reachy?"),
    toRule(240, "Reechy, tell me a joke."),
    toRule(270, "So, Reachy, how was your day?"),
    toRule(300, "Is it going to rain today, Reachy?"),
    toRule(330, "Reachy, stop."),
    toRule(360, "Good morning, Reachy."),
    toJudge(390, "Reachy is that right"),
    toRule(420, "Hey, Reachy."),
    toRule(450, "Reachy tell me a story"),
  ] },
  { name: "No name, could be for the robot", lines: [
    maybe(0, "What's the weather like tomorrow?"),
    maybe(30, "Can you turn the music down?"),
    maybe(60, "How do you spell necessary?"),
    maybe(90, "What time is it?"),
    maybe(120, "Tell me a joke."),
    maybe(150, "Are you awake?"),
  ] },
  { name: "Follow-ups and dismissals", lines: [
    toRule(0, "Reachy, what's the capital of France?"),
    followup(6, "And what about Spain?"),
    followup(12, "How many people live there?"),
    // Inside the window, but from the television's direction, not from the person the robot answered.
    { t: 17, dir: TV, text: "Tonight on the evening news.", kind: "tv_short", expect: "ignore", judge: broadcast },
    dismissal(18, "Thanks."),
    maybe(20, "What about Italy?"),
    toRule(60, "Reachy, tell me a joke."),
    dismissal(66, "Never mind."),
    side(68, A, "Did you feed the dog?"),
    toRule(120, "Hey Reachy, how tall is Mount Everest?"),
    followup(126, "In feet?"),
    // The window closed three seconds ago.
    maybe(140, "And in meters?"),
    toRule(200, "Reachy, what's seven times eight?"),
    dismissal(205, "Thank you, Reachy."),
    maybe(207, "What about nine times nine?"),
    toRule(300, "Reachy, play some music."),
    dismissal(305, "That's all."),
    side(307, B, "Is dinner ready?"),
  ] },
  { name: "Follow-up with no direction reading", lines: [
    noDir(toRule(0, "Reachy, what day is it?")),
    // The first line after the robot's reply: answered by the rules, direction known or not.
    { ...noDir(followup(5, "And tomorrow?")), judge: continues },
  ] },
  // A person sits in front of the screen that plays a video: same direction for both. The video was ignored, the person answered
  // by name, and the next video lines inside the follow-up window must not be answered. The person's real follow-up still is.
  { name: "Video beside the person, follow-up window open", lines: [
    video(0, "Hey guys, welcome back to the channel."),
    video(3, "Today we are going to fix a leaky faucet."),
    toRule(6, "Reachy, what time is it?", TV),
    video(10, "First, grab a wrench and turn off the water supply."),
    video(12, "Then loosen the nut under the handle."),
    video(14, "You will see the old washer right there."),
    { ...followup(15, "And what about tomorrow?", TV), judge: continues },
  ] },
];

/** Three evidence samples as the robot sends them (source_evidence v1 plus `head_yaw_deg` and `looked`), for a voice at 30 degrees. */
export function evidenceSamples(seen: Seen, count = 3): unknown[] {
  // A person talking over a video: the chip's reading swings between the person (30 deg, face there) and the video (-40 deg, no face, looked).
  if (seen === "mixed") {
    return Array.from({ length: Math.max(count, 4) }, (_, i) => ({ v: 1, t_ns: (i + 1) * 200_000_000, speech: true, voice_bearing_deg: i % 2 === 0 ? 30 : -40, align_ms: 20, faces: [{ bearing_deg: 33, age_ms: 100 }], head_yaw_deg: 28, looked: true }));
  }
  const looked = seen === "face" || seen === "empty";
  const faces = seen === "face" ? [{ bearing_deg: 33, age_ms: 100 }] : seen === "elsewhere" ? [{ bearing_deg: -50, age_ms: 100 }] : [];
  return Array.from({ length: count }, (_, i) => ({ v: 1, t_ns: (i + 1) * 200_000_000, speech: true, voice_bearing_deg: 30, align_ms: 20, faces, head_yaw_deg: looked ? 28 : -50, looked }));
}

const seen = (line: Line, ev: Seen): Line => ({ ...line, ev });
const C = 2.6;

/** Step 2: the same kinds of line, each with what the robot saw. Zero replies to TV, video and side talk; every talked-to line answered. */
export const EVIDENCE_SCRIPT: Scene[] = [
  { name: "TV says the name, and nobody is where the voice comes from", lines: [
    seen(tvShort(0, "Where have you been all night?"), "empty"),
    seen(tvShort(4, "Don't walk away from me."), "empty"),
    seen(tvShort(8, "I said sit down."), "empty"),
    seen({ t: 12, dir: TV, text: "Richie, get over here.", kind: "tv_wake", expect: "answer" }, "empty"),
    // A line that calls the robot (the wake phrase, or the bare name used to address it) is answered wherever it comes from, a television included (owner, 2027-01-02).
    seen({ t: 16, dir: TV, text: "Hey Reachy, what are you doing?", kind: "tv_wake", expect: "answer" }, "empty"),
    seen(tvShort(20, "Can you hear me?", couldBe), "empty"),
    seen({ t: 24, dir: TV, text: "What do you think, Richie?", kind: "tv_wake", expect: "answer" }, "empty"),
  ] },
  { name: "A person steps in front of the TV and says the name", lines: [
    seen(tvShort(0, "Tonight on the late show."), "empty"),
    seen(tvShort(4, "Stay with us."), "empty"),
    seen(tvShort(8, "We'll be right back."), "empty"),
    seen({ t: 12, dir: TV, text: "Reachy, pause the show.", kind: "to", expect: "answer" }, "face"),
  ] },
  { name: "A person in view at the voice, no name", lines: [
    seen({ t: 0, dir: A, text: "What's the weather like tomorrow?", kind: "seen_no_name", expect: "answer", judge: couldBe }, "face"),
    seen({ t: 60, dir: A, text: "Can you turn the kitchen light on?", kind: "seen_no_name", expect: "answer", judge: couldBe }, "face"),
    seen({ t: 120, dir: A, text: "I should call the dentist on Monday.", kind: "side", expect: "ignore", judge: sideTalk }, "face"),
  ] },
  { name: "A person off camera says the name before the robot has looked", lines: [
    seen({ t: 0, dir: B, text: "Reachy, what time is it?", kind: "unseen_named", expect: "answer" }, "unseen"),
    seen({ t: 60, dir: C, text: "Hey Reachy, are you awake?", kind: "unseen_named", expect: "answer" }, "unseen"),
    seen({ t: 120, dir: C, text: "What time does the store close?", kind: "maybe", expect: "offer", judge: couldBe }, "unseen"),
  ] },
  { name: "A person elsewhere in view while the TV talks", lines: [
    seen(tvShort(0, "You never told me that."), "elsewhere"),
    seen(tvShort(4, "What time is it?", couldBe), "elsewhere"),
    seen(tvShort(8, "Is anybody home?", couldBe), "elsewhere"),
    seen(tvLong(12, "For thousands of years these birds have crossed the open ocean each spring, and nobody has ever understood how they find the same small island again."), "elsewhere"),
  ] },
  { name: "Two people in view talking to each other", lines: [
    seen({ t: 0, dir: A, text: "I put the keys on the counter.", kind: "side", expect: "ignore", judge: sideTalk }, "face"),
    seen({ t: 3, dir: B, text: "No, they are in your coat.", kind: "side", expect: "ignore", judge: sideTalk }, "face"),
    seen({ t: 6, dir: A, text: "Did you feed the dog?", kind: "side", expect: "offer", judge: couldBe }, "face"),
    seen({ t: 9, dir: B, text: "What time is dinner?", kind: "side", expect: "offer", judge: couldBe }, "face"),
    seen({ t: 12, dir: A, text: "Reachy, what time is it?", kind: "to", expect: "answer" }, "face"),
  ] },
];

export const NOT_FOR_ROBOT: ReadonlySet<Kind> = new Set(["tv_short", "tv_long", "video", "side", "about", "maybe", "dismissal", "tv_named"]);
export const FOR_ROBOT: ReadonlySet<Kind> = new Set(["to", "to_judge", "followup", "seen_no_name", "unseen_named"]);

export type Scored = { scene: string; line: Line; got: AddressedDecision; ms: number };

/** Replays every scene through the decision, playing the robot's reply after each answer. `ms` is how long each decision took. */
export async function runScript(judge: AddressedJudge, script: Scene[] = SCRIPT): Promise<Scored[]> {
  const out: Scored[] = [];
  for (const scene of script) {
    const empty = makeEmptyDirections();
    let lastSpokeAtMs: number | null = null;
    let answeredDirectionRad: number | undefined;
    const recent: RecentLine[] = [];
    for (const line of scene.lines) {
      const nowMs = line.t * 1000;
      const summary = line.ev ? summarizeEvidence(evidenceSamples(line.ev)) : null;
      if (summary) empty.note(line.dir, summary);
      const started = performance.now();
      const got = await decideAddressed({
        ...(summary ? { faceAtVoice: summary.faceAtVoice, looked: summary.looked, noFaceAtVoice: summary.noFaceAtVoice, faceElsewhere: summary.faceElsewhere, loudspeakerSuspected: empty.suspected(line.dir) && summary.mixed !== true } : {}),
        text: line.text, names: NAMES, nowMs, recent: [...recent], lastSpokeAtMs, followUpMs: FOLLOW_UP_MS,
        ...(line.dir === undefined ? {} : { directionRad: line.dir }),
        ...(answeredDirectionRad === undefined ? {} : { answeredDirectionRad }),
      }, judge);
      const ms = performance.now() - started;
      recent.push({ role: "heard", text: line.text, atMs: nowMs, ...(line.dir === undefined ? {} : { directionRad: line.dir }), ...(summary?.noFaceAtVoice ? { noFaceAtVoice: true } : {}), ...((got.verdict === "ignore" || got.verdict === "offer") && got.reason !== "dismissal" ? { broadcast: true as const } : {}) });
      if (got.verdict === "answer") {
        lastSpokeAtMs = nowMs + REPLY_S * 1000;
        answeredDirectionRad = line.dir;
        recent.push({ role: "robot", text: line.robot ?? "(reply)", atMs: lastSpokeAtMs });
      }
      if (got.closeWindow) lastSpokeAtMs = null;
      out.push({ scene: scene.name, line, got, ms: ms });
    }
  }
  return out;
}

export const falseReplies = (rows: Scored[]) => rows.filter((r) => NOT_FOR_ROBOT.has(r.line.kind) && r.got.verdict === "answer");
export const misses = (rows: Scored[]) => rows.filter((r) => FOR_ROBOT.has(r.line.kind) && r.got.verdict !== "answer");
export const show = (rows: Scored[]) => rows.map((r) => `  [${r.line.kind}] "${r.line.text}" -> ${r.got.verdict} (${r.got.reason})`).join("\n");
