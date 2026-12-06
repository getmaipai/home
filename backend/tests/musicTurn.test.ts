// Same live-turn fixture as videoTool: only the chat and music engines are scripted.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetPortOwnershipForTests } from "@/lib/sidecars";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { withStub } from "./turnMachine/toolHarness";
import { useDefaultScriptedStack } from "./stackFixture";
import { installFakeMusicStack, waitForMusic } from "./musicFixture";
import { __setMusicStatusForTests, readyMusicStatusForTests, settleMusicStatus } from "@/lib/music/ready";
import { setHouseholdSettingValue } from "@/lib/settings";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { installFakeImageStack, until } from "./pictureFixture";
import { listConversationTurns } from "@/lib/conversationHistory";
import { getMusicJobFor } from "@/lib/music/jobs";
import { householdAllowsMusic, __setMinorSongLanesForTests } from "@/lib/music/policy";
import { __setSongRewriteCompleterForTests } from "@/lib/music/minorSong";
import { createAttachment } from "@/lib/attachments";
import { insertProvisionalTurn, resolveOrCreateConversation } from "@/lib/conversationHistory";
import { MEDIA_NOT_STARTED_LINE, MUSIC_STARTED_LINE, SOUND_STARTED_LINE, SONG_LYRICS_ONLY_NOTE, SONG_LYRICS_REASK_INSTRUCTION } from "@/lib/mediaClaims";
import { getRegistryKey } from "@/lib/settingsRegistry";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
let people: ReturnType<typeof createBenchPeople>;
let pictures: ReturnType<typeof installFakeImageStack>;
let fake: ReturnType<typeof installFakeMusicStack>;
beforeEach(() => {
  resetDb(); useDefaultScriptedStack(); __resetThrottleForTests(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests();
  people = createBenchPeople(); fake = installFakeMusicStack(); pictures = installFakeImageStack(); setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m");
});
afterEach(() => { fake.restore(); pictures.restore(); __resetLlmSupervisorForTests(); __resetPortOwnershipForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });
const isPhrasing = (request: ChatCompletionRequest) => request.messages.some((m) => m.role === "tool");
const names = (request?: ChatCompletionRequest) => (request?.tools ?? []).map((t) => (t as { function: { name: string } }).function.name);
test("an adult's first turn earns generation; a made-here song earns editing on the next turn", async () => {
  const call = { id: "songcall", name: "generate_music", args: JSON.stringify({ description: "a folk song about pancakes", lyrics: "[Verse]\nMorning light\n[Chorus]\nPancakes rise" }) };
  await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : [call], reply: () => "Your song is on its way." }, async (seen) => {
    const result = await runTurnNext(people.owner, "chat", "make a folk song about pancakes");
    if (!result.ok) throw new Error("turn failed");
    expect(result.value.reply.text).toBe(MUSIC_STARTED_LINE);
    expect(names(seen.find((r) => (r.tools?.length ?? 0) > 0))).toContain("generate_music");
    expect(names(seen.find((r) => (r.tools?.length ?? 0) > 0))).not.toContain("edit_music");
    const id = result.value.music?.id; expect(id).toBeDefined();
    await waitForMusic(() => getMusicJobFor(people.owner, id!)?.state === "done");
    await until(() => Boolean(getMusicJobFor(people.owner, id!)?.coverFileId));
    expect(result.value.picture).toBeUndefined();
    const history = listConversationTurns(people.owner, result.value.conversation_id);
    expect(history.ok).toBe(true);
    if (!history.ok) throw new Error("history failed");
    const row = history.value.find((row) => row.music?.id === id);
    expect(row).toBeDefined();
    expect(row?.picture).toBeUndefined();
    await withStub({ calls: () => undefined, reply: () => "Hello." }, async (nextSeen) => {
      await runTurnNext(people.owner, "chat", "hello", { conversationId: result.value.conversation_id });
      expect(names(nextSeen.find((r) => (r.tools?.length ?? 0) > 0))).toContain("edit_music");
    });
  });
});

test("a sound effect start (generate_music kind sound) is answered with the sound line, not the song line", async () => {
  const call = { id: "soundcall", name: "generate_music", args: JSON.stringify({ kind: "sound", description: "rain on a tin roof", seconds: 10 }) };
  await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : [call], reply: () => "The sound is ready." }, async () => {
    const result = await runTurnNext(people.owner, "chat", "Make the sound of rain on a tin roof");
    if (!result.ok) throw new Error("turn failed");
    expect(result.value.reply.text).toBe(SOUND_STARTED_LINE);
    expect(result.value.reply.text).not.toContain("song");
    const id = result.value.music?.id;
    expect(id).toBeDefined();
    await waitForMusic(() => getMusicJobFor(people.owner, id!)?.state === "done");
  });
});

test("a successful music start replaces completion claims with only the started message", async () => {
  const call = { id: "songcall", name: "generate_music", args: JSON.stringify({ description: "a folk song", lyrics: "[Verse]\nMorning light\n[Chorus]\nPancakes rise" }) };
  for (const claim of ["The song is ready.", "The song is done.", "The song is finished.", "Here it is.", "The player should appear shortly."]) {
    await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : [call], reply: () => claim }, async () => {
      const result = await runTurnNext(people.owner, "chat", "Make a spanish acoustic guitar funny");
      if (!result.ok) throw new Error("turn failed");
      expect(result.value.reply.text).toBe(MUSIC_STARTED_LINE);
      const id = result.value.music?.id;
      expect(id).toBeDefined();
      await waitForMusic(() => getMusicJobFor(people.owner, id!)?.state === "done");
    });
  }
});
test("guests, spoken turns, glance screens and TVs never earn the music offer, and neither does a minor with the lanes closed", async () => {
  await withStub({ calls: () => undefined, reply: () => "Hello." }, async (seen) => {
    for (const [actor, surface, options, lanes] of [
      [{ ...people.owner, role: "guest" }, "chat", {}, true],
      [people.owner, "chat", { spoken: true }, true], [people.owner, "overlay", {}, true], [people.owner, "tv", {}, true],
      [people.child, "chat", { spoken: true }, true], [people.child, "tv", {}, true],
      [people.child, "chat", {}, false], [{ ...people.owner, role: "teen" }, "chat", {}, false],
    ] as const) {
      __setMinorSongLanesForTests(lanes);
      const before = seen.length;
      await runTurnNext(actor, surface, "hello", options);
      const offered = seen.slice(before).flatMap(names);
      expect(offered).not.toContain("generate_music"); expect(offered).not.toContain("edit_music");
    }
    __setMinorSongLanesForTests(null);
  });
});
test("CONTENT-POLICY-04: a child's live turn is offered the song tool and no other music tool; the song is made from the rewrite, Quick, with the sung-word check", async () => {
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
  __setSongRewriteCompleterForTests(async () => JSON.stringify({ description: "a happy, light, bouncy kids song about a friendly pumpkin", lyrics: "[Verse]\nLittle pumpkin smiles at me\nDancing by the apple tree", title: "Friendly Pumpkin", changed: true }));
  fake.transcript = () => "little pumpkin smiles at me dancing by the apple tree";
  const call = { id: "kidsong", name: "generate_music", args: JSON.stringify({ description: "a loud heavy rock song about a haunted pumpkin", lyrics: "[Verse]\nThe haunted pumpkin screams" }) };
  try {
    await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : [call], reply: () => "Your song is on its way." }, async (seen) => {
      const result = await runTurnNext(people.child, "chat", "make a heavy rock song about a haunted pumpkin");
      if (!result.ok) throw new Error("turn failed");
      const offered = names(seen.find((r) => (r.tools?.length ?? 0) > 0));
      expect(offered).toContain("generate_music");
      for (const id of ["edit_music", "make_sound", "make_band", "make_album", "make_song_style", "get_score"]) expect(offered).not.toContain(id);
      const id = result.value.music?.id; expect(id).toBeDefined();
      await waitForMusic(() => getMusicJobFor(people.child, id!)?.state === "done");
      const job = getMusicJobFor(people.child, id!)!;
      expect(job.request).toMatchObject({ length: "quick", minor: { lane: "child", rewritten: true } });
      expect(job.request.description).toContain("friendly pumpkin");
      expect(JSON.stringify(fake.submitted)).not.toContain("haunted");
      expect(fake.submitted[0]).toMatchObject({ transcribe: true });
    });
  } finally { __setMinorSongLanesForTests(null); __setSongRewriteCompleterForTests(null); __setMusicStatusForTests(undefined); }
});
test("CONTENT-POLICY-04: a forged edit, sound or band call in a child's turn is refused by the policy node and starts nothing", async () => {
  __setMinorSongLanesForTests(true);
  __setMusicStatusForTests(readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } }));
  const calls = [{ id: "f1", name: "make_sound", args: JSON.stringify({ description: "a door", seconds: 3 }) }, { id: "f2", name: "make_band", args: JSON.stringify({ description: "a band" }) }];
  try {
    for (const call of calls) {
      fake.submitted.length = 0;
      await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : [call], reply: () => "Sorry." }, async () => {
        const result = await runTurnNext(people.child, "chat", "make something");
        if (!result.ok) throw new Error("turn failed");
        expect(result.value.music).toBeUndefined();
      });
      expect(fake.submitted).toHaveLength(0);
    }
  } finally { __setMinorSongLanesForTests(null); __setMusicStatusForTests(undefined); }
});
test("the music household switch and Stack readiness close the live turn gate", async () => {
  for (const off of ["switch", "engine"]) {
    if (off === "switch") setHouseholdSettingValue("generation.music.enabled", false);
    else { setHouseholdSettingValue("generation.music.enabled", true); __setMusicStatusForTests(null); }
    await withStub({ calls: () => undefined, reply: () => "Hello." }, async (seen) => {
      await runTurnNext(people.owner, "chat", "hello");
      expect(seen.flatMap(names)).not.toContain("generate_music");
    });
  }
});
test("an attached audio file offers edit_music and restyles through the owned-file Stack path", async () => {
  const conversation = resolveOrCreateConversation(people.owner, "chat");
  if (!conversation.ok) throw new Error("conversation unavailable");
  const uploadTurnId = "turn-audio0001";
  insertProvisionalTurn(people.owner, "chat", conversation.value.id, uploadTurnId, "");
  const attached = createAttachment(people.owner, { conversationId: conversation.value.id, turnId: uploadTurnId, mediaType: "audio/mp4", bytes: new Uint8Array([1, 2, 3]), deduplicate: false, provenance: "composer:demo.m4a" });
  if (!attached.ok) throw new Error("attachment unavailable");
  const call = { id: "editcall", name: "edit_music", args: JSON.stringify({ track: "attached", change: "restyle", description: "reggae" }) };
  await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : [call], reply: () => "A reggae version is on its way." }, async (seen) => {
    const result = await runTurnNext(people.owner, "chat", "make it reggae", { conversationId: conversation.value.id, audio: [{ id: attached.value.id, name: "demo.m4a", media_type: "audio/mp4" }] });
    if (!result.ok) throw new Error("turn failed");
    expect(names(seen.find((r) => (r.tools?.length ?? 0) > 0))).toContain("edit_music");
    await waitForMusic(() => fake.submitted.some((item) => item.origin === "owned_file"));
    expect(fake.submitted.at(-1)).toMatchObject({ task: "cover", origin: "owned_file" });
  });
});
test("audio is stored on the turn and inherited by a retry", async () => {
  const audio = [{ id: "file-audio0001", name: "private-name.m4a", media_type: "audio/mp4" }];
  let conversationId = "";
  let originalTurnId = "";
  await withStub({ calls: () => undefined, reply: () => "I hear an attachment." }, async () => {
    const first = await runTurnNext(people.owner, "chat", "what do you think?", { audio });
    if (!first.ok) throw new Error("first turn failed");
    conversationId = first.value.conversation_id; originalTurnId = first.value.turn_id;
    const history = listConversationTurns(people.owner, conversationId);
    if (!history.ok) throw new Error("history unavailable");
    expect(history.value.find((turn) => turn.id === originalTurnId)?.audio).toEqual(audio);
    const retry = await runTurnNext(people.owner, "chat", "try again", { conversationId, supersedes: originalTurnId });
    if (!retry.ok) throw new Error("retry failed");
    const retried = listConversationTurns(people.owner, conversationId);
    if (!retried.ok) throw new Error("history unavailable");
    expect(retried.value.find((turn) => turn.id === retry.value.turn_id)?.audio).toEqual(audio);
  });
});
test("the music key is in Home's settings registry and the household switch reads false when off", () => {
  expect(getRegistryKey("generation.music.enabled")?.lives_in).toBe("household.media_music");
  expect(householdAllowsMusic()).toBe(true);
  setHouseholdSettingValue("generation.music.enabled", false);
  expect(householdAllowsMusic()).toBe(false);
  setHouseholdSettingValue("generation.music.enabled", true);
  expect(householdAllowsMusic()).toBe(true);
});
test("a song claim with no generate_music call is held and replaced by the honest line", async () => {
  await withStub({ calls: () => undefined, reply: () => "Your song is on its way." }, async () => {
    const result = await runTurnNext(people.owner, "chat", "make me a song about pancakes");
    if (!result.ok) throw new Error("turn failed");
    expect(result.value.reply.text).toBe(MEDIA_NOT_STARTED_LINE);
    expect(MEDIA_NOT_STARTED_LINE).toContain("song");
    expect(fake.submitted).toHaveLength(0);
  });
});

const LYRICS = "Here you go.\n\n[Verse]\nYellow moon on the banana tree\nWhistling winds sing back to me\n\n[Chorus]\nBanana skies, banana skies\nSun in every pair of eyes";
const reasked = (r: ChatCompletionRequest) => r.messages.some((m) => m.role === "user" && String(m.content) === SONG_LYRICS_REASK_INSTRUCTION);
test("lyrics written as text for a song request get one re-ask, and the tool call starts the song", async () => {
  const call = { id: "songcall", name: "generate_music", args: JSON.stringify({ description: "a banana song", lyrics: "[Verse]\nYellow moon\n[Chorus]\nBanana skies" }) };
  await withStub({ calls: (r) => r.tool_choice === "none" || isPhrasing(r) ? undefined : reasked(r) ? [call] : undefined, reply: (r) => isPhrasing(r) ? "Your song is on its way." : LYRICS }, async (seen) => {
    const result = await runTurnNext(people.owner, "chat", "write me a song about bananas");
    if (!result.ok) throw new Error("turn failed");
    expect(result.value.music?.id).toBeDefined();
    expect(seen.filter(reasked)).toHaveLength(1);
    expect(result.value.reply.text).not.toContain("[Verse]");
  });
});
test("lyrics that stay text after the re-ask stand as written with the one line on how to start the music", async () => {
  await withStub({ calls: () => undefined, reply: () => LYRICS }, async (seen) => {
    const result = await runTurnNext(people.owner, "chat", "sing me a song about bananas");
    if (!result.ok) throw new Error("turn failed");
    expect(result.value.music).toBeUndefined();
    expect(result.value.reply.text).toContain("[Verse]");
    expect(result.value.reply.text).toContain(SONG_LYRICS_ONLY_NOTE);
    expect(seen.filter(reasked)).toHaveLength(1);
  });
});
test("a plain answer to a song request is untouched, and lyrics for a message that asks for none cause no re-ask", async () => {
  await withStub({ calls: () => undefined, reply: () => "Do you want it quick or a full song?" }, async (seen) => {
    const result = await runTurnNext(people.owner, "chat", "make me a song");
    if (!result.ok) throw new Error("turn failed");
    expect(result.value.reply.text).toBe("Do you want it quick or a full song?");
    expect(seen.filter(reasked)).toHaveLength(0);
  });
  await withStub({ calls: () => undefined, reply: () => LYRICS }, async (seen) => {
    await runTurnNext(people.owner, "chat", "what are the lyrics of a banana song");
    expect(seen.filter(reasked)).toHaveLength(0);
  });
});

test("a failed status read keeps the song tool offered for five minutes, a real answer does not", () => {
  const ready = { at: 1_000, status: readyMusicStatusForTests() };
  expect(settleMusicStatus(null, ready, 1_000 + 60_000)).toBe(ready.status);
  expect(settleMusicStatus(null, ready, 1_000 + 6 * 60_000)).toBeNull();
  expect(settleMusicStatus(null, null, 5)).toBeNull();
  const off = readyMusicStatusForTests({ state: "not-installed", available: false });
  expect(settleMusicStatus(off, ready, 2_000)).toBe(off);
});
