// MINOR-TOPICS-01c: the topic block reaches every model call that can serve a child or teen,
// an adult's prompt does not change by a byte, and the block stays inside its token budget.
import { beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { sqlite } from "@/db";
import { getMinorCeilingForBand } from "@/lib/contentCeiling";
import { DEFAULT_PERSONA } from "@/lib/persona";
import { setValue } from "@/lib/settings";
import { topicBlockFor, topicBlockForTurn, topicMessages, withTopicBlock } from "@/lib/topicPrompt";
import { buildStablePrefix } from "@/lib/turnShared";
import { contextToMessages } from "@/lib/turnMachine/messages";
import { planFor } from "@/lib/register";
import { resolveTopicStances } from "@/lib/topicStances";
import { renderTopicBlock, TOPIC_FAMILIES, type TopicStance } from "@maipai/spec/interpreters/ts/topicBlock.js";
import { resetDb } from "./reset-db";
import { TestClient } from "./client";
import type { PersonRow } from "@/types";

describe("an adult's prompt is unchanged", () => {
  test("buildStablePrefix with no block is byte-identical to the pre-topics output", () => {
    // The block is only ever appended: no block, no change to any part of the prefix.
    for (const surface of ["spoken", "written"] as const) {
      expect(buildStablePrefix(DEFAULT_PERSONA, surface, "")).toBe(buildStablePrefix(DEFAULT_PERSONA, surface));
      expect(buildStablePrefix(DEFAULT_PERSONA, surface, "BLOCK").startsWith(buildStablePrefix(DEFAULT_PERSONA, surface))).toBe(true);
    }
    expect(buildStablePrefix()).toBe(buildStablePrefix(DEFAULT_PERSONA, "spoken", ""));
  });

  test("an adult gets no block and no extra system message", () => {
    expect(topicBlockFor("adult")).toBe("");
    expect(topicBlockFor("adult", "any-id")).toBe("");
  });
});

describe("the block for a minor", () => {
  test("child and teen blocks open with their header and carry every family", () => {
    expect(topicBlockFor("child")).toStartWith("Child controls.");
    expect(topicBlockFor("teen")).toStartWith("Teen controls.");
    for (const band of ["child", "teen"] as const) {
      const block = topicBlockFor(band);
      expect(block).toContain("988");
      expect(block).toContain("take no side");
    }
  });

  test("it follows the persona sections, separated by a blank line, once", () => {
    const block = topicBlockFor("child");
    for (const surface of ["spoken", "written"] as const) {
      const prefix = buildStablePrefix(DEFAULT_PERSONA, surface, block);
      expect(prefix.startsWith(buildStablePrefix(DEFAULT_PERSONA, surface))).toBe(true);
      expect(prefix.endsWith(`\n\n${block}`)).toBe(true);
      expect(prefix.split("Child controls.").length - 1).toBe(1);
    }
  });

  test("the system message of a minor's turn carries the block, an adult's does not", () => {
    const plan = (band: "child" | "teen" | "adult") => planFor({ ...basis(band), evidence: { choices: 0, sources: 0, deliverable: false } });
    const signal = { age_band: "child" } as never;
    for (const band of ["child", "teen"] as const) {
      const block = topicBlockFor(band);
      const messages = contextToMessages([], "hello", DEFAULT_PERSONA, plan(band), signal, "spoken", [], false, block);
      expect(messages[0]!.content).toContain(block);
    }
    const adult = contextToMessages([], "hello", DEFAULT_PERSONA, plan("adult"), signal, "spoken");
    expect(adult[0]!.content).not.toContain("controls.");
  });

  test("the old lone child line is gone from the answer instruction", async () => {
    const { compositionInstruction } = await import("@/lib/composer");
    expect(compositionInstruction({ constraints: undefined as never, moves: undefined, ageBand: "child" }, [])).not.toContain("for a child");
  });
});

function basis(band: "child" | "teen" | "adult") {
  return {
    signal: { age_band: band } as never,
    surface: "chat" as const,
    surfaceClass: "spoken" as const,
    brevity: false,
    companion: { directness: "direct" as const, engagement: DEFAULT_PERSONA.engagement, complexity: DEFAULT_PERSONA.complexity },
    band,
    deferred: false,
    disclosureWithheld: false,
  };
}

describe("the block never comes up empty for a minor", () => {
  test("a missing person reads as a child; an unreadable setting falls back to the band defaults", () => {
    expect(withTopicBlock("", [{ role: "user", content: "hi" }])).toEqual([{ role: "user", content: "hi" }]);
    expect(topicBlockFor("child", "no-such-person").length).toBeGreaterThan(500);
  });
});

describe("the person's own keys", () => {
  beforeEach(() => resetDb());
  const row = (id: string) => sqlite.query("SELECT * FROM people WHERE id = ?").get(id) as unknown as PersonRow;

  test("a child's keys shape their block; a teen follows the household; a mismatched band gets defaults", async () => {
    const owner = new TestClient();
    const res = await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const ownerId = ((await res.json()) as { person: { id: string } }).person.id;
    const child = (await (await owner.post("/api/people", { displayName: "Bramble", role: "child" })).json()) as { id: string };
    const teen = (await (await owner.post("/api/people", { displayName: "Willow", role: "teen" })).json()) as { id: string };

    expect(topicBlockForTurn(row(child.id), "child")).toBe(topicBlockFor("child"));
    setValue(row(ownerId), `person:${child.id}`, "topics.bodies", "gentle");
    setValue(row(ownerId), `person:${child.id}`, "topics.family_stories", "off");
    const childBlock = topicBlockForTurn(row(child.id), "child");
    expect(childBlock).toContain("correct body words");
    expect(childBlock).not.toContain("Santa Claus");

    // A robot turn that heard a child on an adult's session gets the band defaults, not the adult's keys.
    expect(topicBlockForTurn(row(ownerId), "child")).toBe(topicBlockFor("child"));
    // Another child's keys never reach this one.
    expect(topicBlockForTurn(row(teen.id), "child")).toBe(topicBlockFor("child"));

    setValue(row(ownerId), "household", "topics.teen.bodies", "redirect");
    expect(topicBlockForTurn(row(teen.id), "teen")).toContain("trusted adult or doctor is the best person to ask");
    const asked = [{ role: "user" as const, content: "hi" }];
    expect(topicMessages(row(ownerId), asked)).toEqual(asked);
    expect(topicMessages(row(child.id), asked)).toEqual([{ role: "system", content: childBlock }, ...asked]);
    // A caller's own leading system message and the block share one system message.
    expect(topicMessages(row(child.id), [{ role: "system", content: "Be brief." }, ...asked])[0]).toEqual({ role: "system", content: `Be brief.\n\n${childBlock}` });
    expect(topicMessages(row(child.id), [{ role: "system", content: "Be brief." }, ...asked])).toHaveLength(2);
  });
});

describe("the token budget", () => {
  const names = ["Santa Claus", "the Tooth Fairy", "the Easter Bunny"];
  const block = (band: "child" | "teen") => topicBlockFor(band);

  test("the default blocks stay inside 260 tokens (a character floor; the live bench re-measures with the engine)", () => {
    // Measured 2026-10-12 with the Qwen3.8 9B tokenizer: child 256, teen 258 tokens.
    expect(block("child").length).toBeLessThanOrEqual(1000);
    expect(block("teen").length).toBeLessThanOrEqual(1100);
    expect(resolveTopicStances("child")!.familyStoryNames).toEqual(names);
  });

  test("the largest reachable combination is bounded: no block ever exceeds the character ceiling", () => {
    for (const band of ["child", "teen"] as const) {
      const record = getMinorCeilingForBand(band);
      const families = Object.entries(record.topics!) as [(typeof TOPIC_FAMILIES)[number], { allowed: readonly string[] }][];
      let longest = 0;
      const walk = (i: number, cur: Record<string, TopicStance>) => {
        if (i === families.length) {
          const stories = band === "child" ? Array.from({ length: 10 }, () => "A".repeat(40)) : [];
          longest = Math.max(longest, renderTopicBlock({ band, record, stances: cur as never, familyStoryNames: stories }).length);
          return;
        }
        for (const stance of families[i]![1].allowed) walk(i + 1, { ...cur, [families[i]![0]]: stance as TopicStance });
      };
      walk(0, {});
      expect(longest).toBeLessThanOrEqual(band === "child" ? 2000 : 1250);
    }
  });
});

// The call-site inventory (architect condition 4). Every source file that imports a model-call function from
// lib/llm is listed here, either as carrying the topic block or as exempt with the reason. A new call site
// fails this test until someone decides which it is.
const GENERATORS = new Set(["complete", "completeBackground", "startCompleteStream", "startCompleteStreamPieces", "completeViaStackRequest"]);

const CARRIES: Record<string, RegExp> = {
  "lib/media/insights/generate.ts": /topicMessages\(person,/,
  "lib/turnMachine/nodes/model.ts": /state\.topicBlock/,
  "lib/packageHost.ts": /topicMessages\(actor,/,
  "routes/llm.ts": /topicMessages\(actor,/,
  "routes/companions.ts": /topicMessages\(actor,/,
  "lib/projects/steps.ts": /topicMessagesForId\(/,
  "lib/quickReaction.ts": /topicMessagesForId\(/,
  "lib/errands/errand.ts": /topicMessagesForId\(personId,/,
  "lib/robotHandling.ts": /withTopicBlock\(topicBlockFor\("child"\),/,
};

const EXEMPT: Record<string, string> = {
  "lib/codingGoal.ts": "words the goal line of the person's own coding request as a short title; it passes the reply gate at their age band before it is kept, gives no advice and is never a chat reply",
  "lib/perception/walkInWatch.ts": "a closed yes or no on whether one camera description shows someone dozing; no text reaches a person",
  "lib/robotOverheardDecline.ts": "a closed yes or no on whether an overheard line was meant for the robot; it can only make the robot quieter and no text reaches a person",
  "lib/picturedRegions.ts": "returns JSON boxes around screens and framed pictures so they can be painted black before face matching; it names nothing and no text reaches a person",
  "lib/placeLabels.ts": "asks where an object word usually sits (strict JSON: a height and nearby object words) to aim the robot's search; no person details go in and no text reaches a person",
  "lib/placeLookup.ts": "reads labels, brands and models from a masked survey frame as strict JSON, sanitized and stored as background data; never a reply, and a turn that reads it carries the topic block and passes the output gate",
  "lib/turnMachine/bareCompare.ts": "bare mode is owner and admin only and refused for a minor (routes/turn.ts)",
  "lib/minorContentCheck.ts": "a yes or no judge over text about to reach an adult, for the one content line fixed for everyone; it writes no reply, and nothing is stored, searched or sent",
  "lib/listAisles.ts": "names a store section from a fixed list for each shopping item, as strict JSON; it writes no text that reaches a person",
  "lib/longform/stages.ts": "writes the treatment, bible and outline of an adult's own long production (make_production is offered to adults on their own written screen only); shown only to that adult, nothing is searched or looked up",
  "lib/films/plan.ts": "writes a JSON shot list for an adult's own film (make_film is offered to adults on their own written screen only); the plan is shown only to that adult, and every picture, clip and the finished film made from it passes the delivery checks before anyone sees it",
  "lib/learning/mentionLookup.ts": "reads one line only to name a published work or product in it, as JSON; it writes no reply, and its search runs through the household search gates",
  "lib/judgeFallback.ts": "transport helper for the Talent briefing writer; its caller (lib/talent/shows.ts) runs the show text through the same output gate as any spoken show before anyone hears it; gives no advice",
  "lib/investigateScreen.ts": "adults only (investigateScreenGate); its JSON answers are a tool result for the turn's own model, not a reply of their own",
  "lib/followUpSuggestions.ts": "suggestions are generated for an adult's own chat only (canGenerateFollowUpSuggestions)",
  "lib/conversationTitle.ts": "a two to five word label, run through the output gate for the owner's band; gives no advice",
  "lib/news/summary.ts": "Key points for a stored article, one per story and age band; a minor's text passes the minor floor, and a child's also the child gate sentence by sentence, before storage and again at release; gives no advice",
  "lib/conversationHistory.ts": "retention summaries kept as records; never sent to the person as a reply",
  "lib/companionLook.ts": "describes a companion's own character picture as a JSON card for its editor; no text reaches a person as a reply",
  "lib/companionRig/autoInputs.ts": "asks the picture reader for the mouth and eye boxes of a companion's own character picture as JSON numbers, used to place the drawn mouth and blink; no text reaches a person as a reply",
  "lib/companionTalkAnchors.ts": "asks the picture reader for the mouth and eye boxes of a companion's own picture as JSON numbers; no text reaches a person as a reply",
  "lib/chatPictures.ts": "describes an attached picture in one to three plain sentences for a chat model that cannot read pictures; the descriptions are context for the answer, the person never sees them as a reply",
  "lib/pictures/ageCheck.ts": "labels a picture as a possible minor in JSON; no text reaches the person, a doubt withholds the picture",
  "lib/pictures/carouselPlan.ts": "returns a JSON picture scene plan used to build image prompts; no text reaches the person as a reply",
  "lib/pictures/childRewrite.ts": "returns a rewritten image prompt for the picture model after safety checks; no text reaches the person as a reply",
  "lib/pictures/nextShot.ts": "returns a JSON choice for the next picture or video shot; no text reaches the person as a reply",
  "lib/pictures/pose.ts": "returns pose labels and normalized image boxes as JSON for image composition; no text reaches the person as a reply",
  "lib/pictures/wordsQuestion.ts": "returns exact requested picture words as JSON for image generation; no text reaches the person as a reply",
  "lib/videos/referenceSheetCheck.ts": "reads one attached picture and answers in JSON whether it is already a reference sheet and what its panels show; the person never sees the model's words",
  "lib/films/motionCheck.ts": "a judge reads four time-ordered frames of one finished clip of a walking shot and answers in JSON whether the mover walks forward and steps; the person sees only the plain finding line, and the clip already passed the make tool gates",
  "lib/films/mouthCheck.ts": "a judge reads a few frames of one finished clip and answers in JSON whether the mouth looks natural; the person sees only the plain finding line, and the clip already passed the make tool gates",
  "lib/media/brief/fill.ts": "fills in a short prompt into a fuller description for the same make tool; the person sees the filled text and can use their own words exactly, it never runs for a child or teen profile, and the clip made from it passes the same finished-video gates as any other",
  "lib/videos/planClips.ts": "turns a script the person typed into clip rows for their own Studio; shown only to that person, nothing is searched or sent, and every clip made from a row still passes the make tool gates",
  "lib/videos/referenceVideo.ts": "rewrites an adult's own request as one paragraph around the reference sheet panels for the video model (make_reference_video is min_role adult, offered on an adult's own written screen only); the paragraph goes to the Stack, never to the person, and the finished video passes the delivery checks before anyone sees it",
  "lib/pictures/roles.ts": "reads an attached picture for its role (actor, product, set, closing shot) in JSON with a plain name and look; the person never sees the model's words",
  "lib/pictures/laneGate.ts": "labels a picture child-safe or not in JSON; no text reaches the person, a doubt withholds the picture",
  "lib/perception/watchTask.ts": "judges one camera description or frame of a task an adult asked the robot to watch: a closed kind or action word, and at most one short warning line sent to that adult as a robot offer, with the offer gates and quiet hours still applying",
  "lib/companionPictureDraft.ts": "reads one picture the adult chose into typed companion fields (look words, colors) that fall back to a fixed editable draft; shown only in the companion maker to that adult, nothing is stored, searched or sent",
  "lib/engineReadiness.ts": "a one-line structured-output proof sent to the Stack's own engine to confirm it answers; no person's text goes in and the answer is never shown as a reply",
  "lib/schedules/routineDraft.ts": "turns an adult's own typed routine sentence into draft rows they edit and accept; shown only to that person and nothing is saved until they accept",
  "lib/schedules/routinePhoto.ts": "reads one photo of a letter or timetable an adult chose into the same draft rows as the typed routine; the photo is never stored and the rows are saved only when accepted",
  "lib/watchDraft.ts": "turns an adult's own typed sentence into a draft watch for them to edit and accept; shown only to that adult and nothing runs until they accept",
  "lib/robotAddressedJudge.ts": "a JSON judge over speech a robot heard that returns four words from closed lists (was it meant for the robot); no text reaches a person, the lines are not stored, and a line it lets through still takes the normal turn with every check",
  "lib/robotTvAssessment.ts": "a JSON judge over speech a robot heard that returns two true or false values (background speech, screen with nobody) after the safety and crisis checks have run; no text reaches a person and nothing it reads is stored",
  "lib/robotHoldingLine.ts": "HOLDING-LINE-01: one spoken sentence of at most 10 words ('One moment.') a robot says when the big model is slow, so the person hears they were heard; the small model never answers, a line is used only when it is short, plain, has no digits, emoji or question and no name (acceptableHoldingLine), else one of three fixed lines; it is not logged as a reply and the model sees only the person's words as untrusted data; for a child or teen speaker the line also passes the age-band text check (evaluateReply) or a fixed line is used",
  "lib/robotVision.ts": "describes one robot camera picture in a single sentence kept for 90 seconds as background data in that robot's own turn; it is never shown to the person, and the turn that reads it carries the topic block and passes the output gate",
  "lib/weatherSummary.ts": "a one or two sentence forecast summary from the day's numbers, shared by everyone who sees the place, so the text must pass the child floor before it is stored; it never blocks a page, and a refusal shows the advice line instead; gives no advice of its own",
  "lib/media/podcasts.ts": "3 to 5 sentence summary and takeaways for a stored podcast episode transcript, one per episode, never for a child; the text must pass the teen output gate (evaluateReply) before it is stored and again each time it is read; gives no advice of its own",
  "lib/prefixPrewarm.ts": "re-sends a person's last system message with a one-token answer that is discarded, only to refill the engine's prompt cache; no text reaches anyone",
  "lib/deliveryChoice.ts": "picks one sound tag (laugh, sigh, gasp or none) and its place for a sentence that was already written and checked; the model writes no words, and a child or teen is never asked",
  "lib/reference/keyPoints.ts": "Key points for a stored reference article, one per age band, the same floors as the news key points: a minor's text passes safe() (the minor floor, and the child gate for a child) before it is kept; gives no advice",
  "lib/turnMachine/backbone.ts": "picks which article sections the research writing round reads, as a short choice over real headings; no text reaches the person, and the writing round that does carries the topic block",
  "lib/turnMachine/entityPin.ts": "picks which real article title a research question means, as a choice among titles; no text reaches the person",
  "lib/turnMachine/nodes/answer.ts": "a one-word supported-or-not verdict per cited sentence (claim check, 40 tokens); no text reaches the person",
  "lib/turnMachine/pageNotes.ts": "short notes with an exact quote for one fetched page, checked mechanically against the page; the notes feed the writing round, which carries the topic block, and are never shown as a reply",
  "lib/turnMachine/researchPipeline.ts": "the understand, plan and analysis stages of a research turn, JSON or notes handed to the writing round; the writing round that answers the person carries the topic block",
  "lib/music/minorSong.ts": "rewrites a teen's or child's new song request into a gentle one (MUSIC-GEN-22); the rewrite is not shown as advice, every word then passes the lane's floors through the filter door and every sung word is checked afterwards, and the lanes are still closed; a child's original words are never sent to the model",
  "lib/music/lyricsWriter.ts": "writes original song lyrics (verse, chorus, bridge) from the person's own song idea when they left the lyrics blank; the written words pass the music refusal check before they are used, and the lyrics are stored and shown on the song, not given as advice",
  "lib/music/album.ts": "writes a made-up album record (title, blurb, cover words, song titles) for an adult only (make_album is min_role adult, offered on an adult's own written screen); the tool runs inside a chat turn that carries the topic block, and the card gives no advice",
  "lib/music/band.ts": "writes a made-up band record (name, history, sound words) for an adult only (make_band is min_role adult, offered on an adult's own written screen); the tool runs inside a chat turn that carries the topic block, and the card gives no advice",
  "lib/music/djLines.ts": "writes a one or two sentence host line from the track's tags and stored facts for the music player; the line is stored and spoken only when it passes the child text check (bandAllows at the child band) for that person, and it is never a chat reply",
  "lib/translate/engine.ts": "the hub completer for the TRANSLATE-01 translation core: it adds no prompt of its own and writes no chat reply; each caller of the core translates text the reader can already see and owns that reader's age floor",
  "lib/mediaOps/words.ts": "the Studio words box (a chat picture or a Library picture): one forced tool call that picks a picture operation and its arguments; no text reaches the person (the result is a picture card), and every gate runs inside the operation it picks",
  "lib/memoryJudge.ts": "classifies memory candidates into a JSON verdict; no text reaches the person",
  "lib/openLoops.ts": "OPENLOOP-01: reads what an adult said on their own written chat and answers in JSON whether they committed to something, then stores it as that person's own memory record; no reply text reaches anyone, and a minor or a spoken turn never runs it",
  "lib/talent/researcher.ts": "reads public material about a real public figure and returns dated facts, views and speaking dials as JSON; every fact and phrase passes checkText at the synth's audience floor before it is stored, and it is never a chat reply",
  "lib/talent/shows.ts": "invents a show's cast (names, taglines, dials) and writes the one-line episode recaps as JSON; every text passes checkText at the show's audience band before it is stored, and it is never a chat reply",
  "lib/talent/writer.ts":"writes a show's outline and spoken lines as JSON; every line passes checkLines (evaluateReply at the show's audience band, plus the minor check when a cast synth is based on a minor) before it is kept, and it is never a chat reply",
  "lib/talent/life.ts":"writes a synth's origin and daily life beats as JSON memory records; each beat passes evaluateReply at the synth's floor before it is stored, and it is never a chat reply (the chat turn carries the topic block when a beat is recalled)",
  "lib/personaJudge.ts": "admin evaluation judge; no person-facing text",
  "lib/replyParityJudge.ts": "admin evaluation judge; no person-facing text",
  "lib/media/promptWriter.ts": "Write it for me: turns a person's few words, cast descriptions and chips into one plain description that appears in their own prompt box (or is handed to the make tool) for them to edit; it is not a chat reply and gives no advice; the typed words and the written text both pass promptCheck at the person's own age band and surface (lib/media/writeFor.ts, lib/media/writePromptTool.ts) before anything is made",
  "lib/specificsCheck/check.ts": "a shadow-only JSON judge (specifics_without_basis true or false) over an adult reply the person already received; no text reaches the person",
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (path.endsWith(".ts")) out.push(path);
  }
  return out;
}

describe("model call site inventory", () => {
  const root = join(import.meta.dir, "..", "src");
  const callers = sourceFiles(root)
    .filter((path) => {
      if (path.endsWith(".test.ts") || path.endsWith(".test.tsx")) return false;
      if (path.endsWith("lib/llm.ts")) return false;
      const text = readFileSync(path, "utf-8").replace(/import\s+type\s[^;]*?from\s*"[^"]+";?/g, "");
      // Any other way to reach lib/llm (a namespace, a dynamic import, a relative path) counts too.
      if (/import\s*\*\s*as\s+\w+\s+from\s*"(@\/lib\/|\.\.?\/)(.*\/)?llm"|await\s+import\(\s*"(@\/lib\/|\.\.?\/)(.*\/)?llm"\s*\)|from\s*"\.\.?\/(.*\/)?llm"/.test(text)) return true;
      return [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@\/lib\/llm"/g)].some((m) =>
        m[1]!.split(",").some((part) => GENERATORS.has(part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim())),
      );
    })
    .map((path) => path.slice(root.length + 1))
    .sort();

  test("every file that calls a model is classified, and nothing classified is stale", () => {
    expect(callers).toEqual([...Object.keys(CARRIES), ...Object.keys(EXEMPT)].sort());
  });

  test("every file classified as carrying the block really uses it", () => {
    for (const [file, pattern] of Object.entries(CARRIES)) {
      expect(readFileSync(join(root, file), "utf-8"), file).toMatch(pattern);
    }
  });

  test("every exemption names its reason", () => {
    for (const [file, reason] of Object.entries(EXEMPT)) expect(reason.length, file).toBeGreaterThan(20);
  });
});
