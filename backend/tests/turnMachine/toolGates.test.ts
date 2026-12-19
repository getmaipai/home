import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { __resetSettingsCacheForTests } from "@/lib/settings";
import { __setPictureStatusForTests, readyStatusForTests } from "@/lib/pictures/ready";
import { __setImageToolsForTests } from "@/lib/imageEdit";
import { __setRoleHealthForTests } from "@/lib/roleHealth";
import { __setVideoStatusForTests, readyVideoStatusForTests } from "@/lib/videos/ready";
import { __setMusicStatusForTests, readyMusicStatusForTests } from "@/lib/music/ready";
import { resolveTurnBudgetBase, withTurnToolGates } from "@/lib/turnMachine/budget";
import { __resetToolGateLatchForTests, budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { resetDb } from "../reset-db";
import { FRAME_TO_PICTURE_TOOL_ID } from "@/lib/videos/frameToPicture";
import type { PersonRow } from "@/types";
import { createHouseholdCompanion, setHouseholdCompanionAudience } from "@/lib/householdCompanions";
import { __reloadRegistryForTests } from "@/lib/settingsRegistry";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { setValue } from "@/lib/settings";

const link = "maipai://news/story/news-1a2b3c4d";

function makePerson(role: string, id = `person-${role}`): PersonRow {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: role, role, avatarSeed: role, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
}

function gateInput(actor: PersonRow, overrides: Partial<Parameters<typeof budgetWithTurnToolGates>[0]> = {}) {
  return {
    budget: resolveTurnBudgetBase(undefined, "adult"),
    actor,
    band: "adult" as const,
    surface: "chat" as const,
    surfaceClass: "written" as const,
    spoken: false,
    temporary: false,
    bare: false,
    ephemeral: false,
    text: "hello",
    musicEditAvailable: () => false,
    ...overrides,
  };
}

async function offered(actor: PersonRow, overrides: Partial<Parameters<typeof budgetWithTurnToolGates>[0]> = {}): Promise<string[]> {
  return (await budgetWithTurnToolGates(gateInput(actor, overrides))).budget.tools_offered;
}

function setReady(ready: boolean): void {
  __setPictureStatusForTests(ready ? readyStatusForTests() : null);
  // VIDEO-WAN-HIDE-01: Wan is in no adult path, so an adult's video is ready only when LTX-2.5 is (the default fixture is the Wan-era status).
  __setVideoStatusForTests(ready ? readyVideoStatusForTests({ ltx25: "ready", ltx25Picture: true }) : null);
  __setMusicStatusForTests(ready ? readyMusicStatusForTests() : null);
}

beforeEach(() => {
  resetDb();
  __resetSettingsCacheForTests();
  __resetToolGateLatchForTests();
  setReady(false);
});

afterEach(() => {
  resetDb();
  __resetSettingsCacheForTests();
  __resetToolGateLatchForTests();
  __setPictureStatusForTests(undefined);
  __setImageToolsForTests(undefined);
  __setRoleHealthForTests({});
  __setVideoStatusForTests(undefined);
  __setMusicStatusForTests(undefined);
});

describe("conversation tool gate latch", () => {
  test("a picture in an adult's chat with pictures and video ready stays within the model's tool limit and keeps identify_thing", async () => {
    const owner = makePerson("owner", "picture-cap-owner");
    setReady(true);
    const ids = await offered(owner, { surface: "chat", surfaceClass: "written", hasPictureInConversation: true, imageCount: 1 });
    expect(ids.length).toBeLessThanOrEqual(16);
    expect(ids).toContain("identify_thing");
  });
  test("impression offer follows the speaker band and robot controls audience floors", async () => {
    const owner = makePerson("owner", "impression-offer-owner");
    const child = makePerson("child", "impression-offer-child");
    const teen = makePerson("teen", "impression-offer-teen");
    const makeSynth = (name: string, audience: "all" | "teen" | "adult") => {
      const made = createHouseholdCompanion({ display_name: name, formality: "formal", complexity: "standard", engagement: "brief", filler_density: "none", behavior: ["Be clear."], examples: ["One.", "Two.", "Three."], status: "ready", audience } as never, { person_id: owner.id, display_name: owner.displayName }, audience, { companion: { status: "ready", audience }, synth: { based_on: { kind: "none", person_id: null, name: null, refresh: "7d", minor: false } } });
      if (!made.ok) throw new Error(made.error);
      if (audience === "all") { const reviewed = setHouseholdCompanionAudience(made.value.id, "all", { person_id: owner.id, display_name: owner.displayName }); if (!reviewed.ok) throw new Error(reviewed.error); }
    };
    makeSynth("Adult audience impression", "adult");
    const device = issueDeviceToken(owner.id, "robot", "StackChan");
    __reloadRegistryForTests();
    const robotOffer = async (actor: PersonRow, band: "child" | "teen" | "adult") => offered(actor, { band, surface: "robot", surfaceClass: "spoken", spoken: true, deviceId: device.deviceId });
    expect(await robotOffer(child, "child")).toContain("impression");
    expect(await robotOffer(teen, "teen")).toContain("impression");
    expect(await robotOffer(owner, "adult")).toContain("impression");
    setValue(owner, `device:${device.deviceId}`, "robot.controls", "child");
    expect(await robotOffer(owner, "adult")).toContain("impression");
    expect(await robotOffer(child, "child")).toContain("impression");
    setValue(owner, `person:${owner.id}`, "companions.allowed", false);
    expect(await robotOffer(owner, "adult")).not.toContain("impression");
    // IMPRESSION-02: chat has the same tool, so it is offered there when companions are on and not when they are off.
    expect(await offered(owner, { surface: "chat", surfaceClass: "spoken", spoken: true })).not.toContain("impression");
    setValue(owner, `person:${owner.id}`, "companions.allowed", true);
    expect(await offered(owner, { surface: "chat", surfaceClass: "spoken", spoken: true })).toContain("impression");
  });
  test("SCENE-01c offers scene by surface structure, excludes guests and bare turns, preserves base set and cap", async () => {
    const actor = makePerson("owner", "scene-gate-owner");
    const base = resolveTurnBudgetBase(undefined, "adult");
    const before = withTurnToolGates(base, true, false, false, false, false, false, false, false, null, true, false, true, false, false, false, true, false, false).tools_offered;
    const after = withTurnToolGates(base, true, false, false, false, false, false, false, false, null, true, false, true, false, false, false, true, false, true).tools_offered;
    expect(after).toContain("scene");
    expect(after.length).toBeLessThanOrEqual(16);
    expect(after.filter((id) => id !== "scene").sort()).toEqual(before.sort());
    expect(await offered(makePerson("guest", "scene-gate-guest"))).not.toContain("scene");
    expect(await offered(actor, { bare: true })).not.toContain("scene");
    expect(await offered(actor, { surface: "robot", surfaceClass: "spoken", spoken: true })).toContain("scene");
  });

  test("FILM-04: make_film is only offered to an adult on their own written chat with video ready", async () => {
    setReady(true);
    const adult = makePerson("owner", "film-adult");
    expect(await offered(adult)).toContain("make_film");
    expect(await offered(makePerson("child", "film-child"), { band: "child" })).not.toContain("make_film");
    expect(await offered(makePerson("teen", "film-teen"), { band: "teen" })).not.toContain("make_film");
    expect(await offered(makePerson("guest", "film-guest"))).not.toContain("make_film");
    expect(await offered(adult, { spoken: true, surfaceClass: "spoken" })).not.toContain("make_film");
    expect(await offered(adult, { surface: "robot", surfaceClass: "written" })).not.toContain("make_film");
    expect(await offered(adult, { bare: true })).not.toContain("make_film");
    expect(await offered(adult, { surface: "overlay", surfaceClass: "glance" })).not.toContain("make_film");
    expect(await offered(adult, { surface: "tv" })).not.toContain("make_film");
  });

  test("the frame-to-picture tool follows edit_video for an adult and is never offered to a child, teen, guest, spoken, robot, bare, overlay or tv turn", async () => {
    setReady(true);
    const adult = makePerson("owner", "frame-adult");
    const adultOffered = await offered(adult);
    expect(adultOffered.includes(FRAME_TO_PICTURE_TOOL_ID)).toBe(adultOffered.includes("edit_video"));
    expect(await offered(makePerson("child", "frame-child"), { band: "child" })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(makePerson("teen", "frame-teen"), { band: "teen" })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(makePerson("guest", "frame-guest"))).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(adult, { spoken: true, surfaceClass: "spoken" })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(adult, { surface: "robot", surfaceClass: "written" })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(adult, { bare: true })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(adult, { surface: "overlay", surfaceClass: "glance" })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
    expect(await offered(adult, { surface: "tv" })).not.toContain(FRAME_TO_PICTURE_TOOL_ID);
  });

  test("offers edit_picture only when this turn has a picture and ready registry operations", async () => {
    const actor = makePerson("owner", "picture-editor-owner");
    __setImageToolsForTests({ state: "idle", phase: null, vision: true, models: { isnet: true, lama: true, esrgan: true }, limits: {}, operations: [], reason: null }, true);
    __setRoleHealthForTests({ image: { availability: "ready", reason: null } });
    const withPicture = await budgetWithTurnToolGates(gateInput(actor, { hasPictureInConversation: true }));
    const withoutPicture = await budgetWithTurnToolGates(gateInput(actor, { hasPictureInConversation: false }));
    expect(withPicture.budget.tools_offered).toContain("edit_picture");
    expect(withPicture.editPictureOps.map((op) => op.id)).toContain("picture.change");
    expect(withoutPicture.budget.tools_offered).not.toContain("edit_picture");
  });

  test("keeps ready engine tools stable within a conversation and isolated across conversations", async () => {
    const actor = makePerson("owner");
    setReady(true);
    const first = await offered(actor, { conversationId: "conversation-a" });
    setReady(false);
    const second = await offered(actor, { conversationId: "conversation-a" });
    const otherConversation = await offered(actor, { conversationId: "conversation-b" });

    expect(second).toEqual(first);
    expect(first).toContain("generate_image");
    expect(first).toContain("generate_video");
    expect(first).toContain("generate_music");
    expect(otherConversation).not.toContain("generate_image");
    expect(otherConversation).not.toContain("generate_video");
    expect(otherConversation).not.toContain("generate_music");

    const otherPerson = makePerson("owner", "person-other-owner");
    const otherPersonSameConversationId = await offered(otherPerson, { conversationId: "conversation-a" });
    expect(otherPersonSameConversationId).not.toContain("generate_image");
    expect(otherPersonSameConversationId).not.toContain("generate_video");
    expect(otherPersonSameConversationId).not.toContain("generate_music");
  });

  test("does not latch an unready engine and offers it when it becomes ready", async () => {
    const actor = makePerson("owner");
    const first = await offered(actor, { conversationId: "waiting-conversation" });
    expect(first).not.toContain("generate_image");
    expect(first).not.toContain("generate_video");
    expect(first).not.toContain("generate_music");

    setReady(true);
    const ready = await offered(actor, { conversationId: "waiting-conversation" });
    expect(ready).toContain("generate_image");
    expect(ready).toContain("generate_video");
    expect(ready).toContain("generate_music");
  });

  test("rechecks live permission gates after readiness has latched", async () => {
    const actor = makePerson("owner");
    setReady(true);
    await offered(actor, { conversationId: "permission-conversation" });
    const blocked = await offered(actor, { conversationId: "permission-conversation", bare: true });

    expect(blocked).not.toContain("generate_image");
    expect(blocked).not.toContain("generate_video");
    expect(blocked).not.toContain("generate_music");
  });

  test("latches edit_music once the conversation has music", async () => {
    const actor = makePerson("owner");
    setReady(true);
    const first = await offered(actor, { conversationId: "music-edit-conversation", musicEditAvailable: () => true });
    const second = await offered(actor, { conversationId: "music-edit-conversation", musicEditAvailable: () => false });

    expect(first).toContain("edit_music");
    expect(second).toContain("edit_music");
  });

  test("latches read_item after a link while retaining its live audience gate", async () => {
    const adult = makePerson("owner");
    const first = await offered(adult, { conversationId: "item-conversation", text: `Read this: ${link}` });
    const second = await offered(adult, { conversationId: "item-conversation", text: "What do you think?" });
    expect(first).toContain("read_item");
    expect(second).toContain("read_item");

    const child = makePerson("child", "person-child");
    const childOffers = await offered(child, { conversationId: "child-conversation", text: `Read this: ${link}`, band: "child" });
    expect(childOffers).not.toContain("read_item");

    const guest = makePerson("guest", "person-guest");
    const guestOffers = await offered(guest, { conversationId: "guest-conversation", text: `Read this: ${link}` });
    expect(guestOffers).not.toContain("read_item");
  });

  test("does not latch without a conversation id", async () => {
    const adult = makePerson("owner");
    setReady(true);
    const first = await offered(adult);
    const itemWithLink = await offered(adult, { text: link });
    setReady(false);
    const second = await offered(adult);
    const itemWithoutLink = await offered(adult, { text: "What do you think?" });

    expect(first).toContain("generate_image");
    expect(second).not.toContain("generate_image");
    expect(itemWithLink).toContain("read_item");
    expect(itemWithoutLink).not.toContain("read_item");
  });
});

describe("MUSIC-LIKE-01: make_band follows a song reference, never the wording", () => {
  const track = "maipai://audio/track/media-a1b2c3d4e5";
  test("a song reference on a music turn offers make_band and not read_item; wording alone offers neither", async () => {
    const adult = makePerson("owner");
    setReady(true);
    const withRef = await offered(adult, { text: `Create a band like this: ${track}` });
    const wordsOnly = await offered(adult, { text: "make me a band like the song I am playing" });
    expect(withRef).toContain("make_band");
    expect(withRef).not.toContain("read_item");
    expect(wordsOnly).not.toContain("make_band");
  });
  test("without music, a child or a guest, or with a news link too, make_band is not offered", async () => {
    const adult = makePerson("owner");
    expect(await offered(adult, { text: track })).not.toContain("make_band");
    setReady(true);
    const mixed = await offered(adult, { text: `${track} and ${link}` });
    expect(mixed).toContain("read_item");
    expect(mixed).not.toContain("make_band");
    const child = makePerson("child", "person-child");
    expect(await offered(child, { text: track, band: "child" })).not.toContain("make_band");
    const guest = makePerson("guest", "person-guest");
    expect(await offered(guest, { text: track })).not.toContain("make_band");
  });
  test("every other gate on at once still fits the sixteen-tool cap", async () => {
    const adult = makePerson("owner");
    setReady(true);
    const all = await offered(adult, { text: track, musicEditAvailable: () => true });
    expect(all).toContain("make_band");
    expect(all.length).toBeLessThanOrEqual(16);
  });
  test("the offer latches for the chat and still needs the live music gate", async () => {
    const adult = makePerson("owner");
    setReady(true);
    expect(await offered(adult, { conversationId: "band-chat", text: track })).toContain("make_band");
    expect(await offered(adult, { conversationId: "band-chat", text: "make it darker" })).toContain("make_band");
    const spoken = await offered(adult, { conversationId: "band-chat", text: "make it darker", surfaceClass: "spoken", spoken: true });
    expect(spoken).not.toContain("make_band");
  });
});


describe("VIDEO-CHAT-01: edit_video is offered only where a clip exists and a video may be made", () => {
  test("an adult with video ready and a finished clip in the chat is offered it; with no clip, or no engine, it is not", async () => {
    const adult = makePerson("owner");
    setReady(true);
    expect(await offered(adult, { videoEditAvailable: () => true })).toContain("edit_video");
    expect(await offered(adult, { videoEditAvailable: () => false })).not.toContain("edit_video");
    expect(await offered(adult)).not.toContain("edit_video");
    expect(await offered(adult, { videoEditAvailable: () => true })).toContain("generate_video");
    setReady(false);
    expect(await offered(adult, { videoEditAvailable: () => true })).not.toContain("edit_video");
  });
  test("a teen, a child, a guest, a spoken turn and a bare turn are never offered it, clip or not", async () => {
    setReady(true);
    const yes = { videoEditAvailable: () => true };
    expect(await offered(makePerson("child", "person-child"), { ...yes, band: "child" })).not.toContain("edit_video");
    expect(await offered(makePerson("teen", "person-teen"), { ...yes, band: "teen" })).not.toContain("edit_video");
    expect(await offered(makePerson("guest", "person-guest"), yes)).not.toContain("edit_video");
    expect(await offered(makePerson("owner"), { ...yes, surfaceClass: "spoken", spoken: true })).not.toContain("edit_video");
    expect(await offered(makePerson("owner", "person-second-owner"), { ...yes, bare: true })).not.toContain("edit_video");
  });
  test("it latches for the chat once a clip exists and still needs the live gates", async () => {
    const adult = makePerson("owner");
    setReady(true);
    expect(await offered(adult, { conversationId: "video-edit-chat", videoEditAvailable: () => true })).toContain("edit_video");
    expect(await offered(adult, { conversationId: "video-edit-chat" })).toContain("edit_video");
    expect(await offered(adult, { conversationId: "video-edit-chat", bare: true })).not.toContain("edit_video");
  });
  test("every other gate on at once, with the planned link reader, still fits sixteen and keeps the video set", async () => {
    const adult = makePerson("owner");
    setReady(true);
    const all = await offered(adult, { text: link, musicEditAvailable: () => true, videoEditAvailable: () => true });
    expect(all).toContain("edit_video");
    expect(all).toContain("generate_video");
    expect(all.length).toBeLessThanOrEqual(16);
  });
});
