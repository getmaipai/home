import { describe, expect, test } from "bun:test";
import { afterEach, beforeEach } from "bun:test";
import { argsWithBrief, briefFor } from "@/lib/media/brief";
import { emptyBrief } from "@/lib/media/brief/schema";
import { resetDb } from "./reset-db";
import { owner } from "./support/testAuth";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { runGenerateVideo } from "@/lib/videos/tool";
import { runGenerateImage } from "@/lib/pictures/tool";
import { installFakeVideoStack } from "./videoFixture";
import { installFakeImageStack, settleStack } from "./pictureFixture";
import type { PersonRow } from "@/types";

let person: PersonRow;
let video: ReturnType<typeof installFakeVideoStack>;
let image: ReturnType<typeof installFakeImageStack>;
beforeEach(async () => { resetDb(); const { row } = await owner(); person = row; setHouseholdSettingValue("generation.kids", true); video = installFakeVideoStack(); image = installFakeImageStack(); __setVideoStatusForTests(readyVideoStatusForTests({ ltx25: "ready" })); });
afterEach(() => { video.restore(); image.restore(); });

function stateFor(actor: PersonRow) { return { actor, surface: "chat" as never, speakerEvidence: undefined, planBasis: { surfaceClass: "written" } as never, plan: undefined as never, conversationId: "conv-1", turnId: "turn-1", temporary: true, ephemeral: false } as never; }

describe("argsWithBrief", () => {
  test("accepts a readable brief and strips its transport fields", () => {
    const brief = emptyBrief({ surface: "video", words: "a dog", lane: "general" });
    brief.inferred.push({ aspect: "subject", value: "brown dog", source: "model", reason: "Added because your words did not say this." });
    brief.readable.text = "A brown dog trots across a sunlit meadow.";
    const result = argsWithBrief({ prompt: "a dog", brief });
    expect(result.used).toBe(true);
    expect(result.args).toMatchObject({ prompt: "a dog", original_prompt: brief.verbatim.words, parsed_brief: brief });
    expect(result.args.brief).toBeUndefined();
  });

  test("ignores invalid, unfaithful and verbatim briefs without changing the prompt", () => {
    const brief = emptyBrief({ surface: "video", words: "A dog says \"stay\".", lane: "general" });
    brief.verbatim.quotes = ["stay"];
    brief.dialogue = [{ speaker: "Marlow", text: "stay", language: "en", delivery: null, order: 0 }];
    brief.readable.text = "A dog trots.";
    for (const args of [{ prompt: "a dog", brief }, { prompt: "a dog", brief: { invalid: true } }, { prompt: "a dog", brief, verbatim: true }]) {
      const result = argsWithBrief(args);
      expect(result.used).toBe(false); expect(result.args.prompt).toBe("a dog"); expect(result.args.brief).toBeUndefined(); expect(result.args.verbatim).toBeUndefined();
    }
  });

  test("video and image use explicit brief text, while absence and verbatim preserve today's prompt", async () => {
    const result = await briefFor(person, { surface: "video", words: "a dog", chosen: [] }, { run: async () => ({ ok: true, text: '{"readable":"A dog trots across a meadow."}' }) });
    if (!result.ok) throw new Error("brief was refused");
    const brief = result.brief;
    // Video quotes must be represented as spoken dialogue as well as readable text.
    brief.verbatim.words = 'a dog says "stay"';
    brief.verbatim.quotes = ["stay"];
    brief.sound.speech = "words_given";
    brief.dialogue = [{ speaker: "the dog", text: "stay", language: "en", delivery: null, order: 0 }];
    brief.readable.text = 'A dog says "stay" while trotting across a meadow.';
    const videoOutcome = await runGenerateVideo({ state: stateFor(person), args: { prompt: "a dog", brief }, callId: "v1", spoken: false });
    expect(videoOutcome.status).toBe("succeeded");
    expect(videoOutcome.args?.prompt).toBe("a dog");
    expect(videoOutcome.args?.parsed_brief).toEqual(brief);
    const baselineVideo = await runGenerateVideo({ state: stateFor(person), args: { prompt: "a dog" }, callId: "v2", spoken: false });
    expect(baselineVideo.args?.prompt).toBe("a dog");
    const verbatimVideo = await runGenerateVideo({ state: stateFor(person), args: { prompt: "a dog", brief, verbatim: true }, callId: "v3", spoken: false });
    expect(verbatimVideo.args?.prompt).toBe(baselineVideo.args?.prompt);
    const bad = structuredClone(brief); bad.verbatim.quotes = ["keep this exact"];
    const invalidVideo = await runGenerateVideo({ state: stateFor(person), args: { prompt: "a dog", brief: bad }, callId: "v4", spoken: false });
    expect(invalidVideo.args?.prompt).toBe("a dog");

    await runGenerateImage({ state: stateFor(person), args: { prompt: "a dog", brief }, callId: "i1", spoken: false }); await settleStack();
    expect(image.submitted[0]?.prompt ?? image.makes[0]?.description).toContain("a dog");
    await runGenerateImage({ state: stateFor(person), args: { prompt: "a dog" }, callId: "i2", spoken: false }); await settleStack();
    expect(image.submitted[1]?.prompt ?? image.makes[1]?.description).toContain("a dog");
    await runGenerateImage({ state: stateFor(person), args: { prompt: "a dog", brief, verbatim: true }, callId: "i3", spoken: false }); await settleStack();
    expect(image.submitted[2]?.prompt ?? image.makes[2]?.description).toContain("a dog");
    const invalid = structuredClone(brief); invalid.verbatim.quotes = ["keep this exact"];
    await runGenerateImage({ state: stateFor(person), args: { prompt: "a dog", brief: invalid }, callId: "i4", spoken: false }); await settleStack();
    expect(image.submitted[3]?.prompt ?? image.makes[3]?.description).toContain("a dog");
  });
});
