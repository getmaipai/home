// The investigate loop with injected engines: what reaches the search is the real buildOutboundQuery's output.
import { expect, test } from "bun:test";
import { investigate, investigateInChat, withoutHousehold, type Cues, type InvestigateDeps } from "@/lib/investigateScreen";
import { registerClipLink, requestDialogueClip, takeDialogueClip } from "@/lib/music/dialogueClips";
import { buildOutboundQuery } from "@/lib/perception/outboundWords";

const clip = { bytes: new Uint8Array(4), pcmRate: 16_000 };
function fake(said: Cues[], over: Partial<InvestigateDeps> = {}) {
  const searched: string[] = [];
  let asked = 0;
  let heard = 0;
  const deps: InvestigateDeps = {
    now: () => 0,
    classify: async () => "media",
    readText: async () => ({ lines: [{ text: "VHS" }], language: "en" }),
    describe: async () => "four people around a table of tapes",
    playingTitle: async () => "Old Tapes Night",
    clip: async () => { asked += 1; return clip; },
    transcribe: async () => "words from the video",
    cues: async () => said[heard++] ?? { names: [], titles: [], clues: [] },
    matchingPictures: async () => [],
    search: async (query) => { searched.push(query); return [{ title: "Tape review", url: "https://example.com/r", text: "" }]; },
    synopsis: async () => "A group reviews old VHS tapes.",
    householdNames: () => ["Sage Nova"],
    ...over,
  };
  return { deps, searched, clips: () => asked };
}
const input = { title: "", picture: new Uint8Array(1), deviceId: "device-1" };

test("title and screen words are searched, then names heard join the search", async () => {
  const { deps, searched } = fake([{ names: ["Mike"], titles: [], clues: ["review"] }, { names: ["Jay"], titles: [], clues: [] }]);
  const found = await investigate(input, deps);
  expect(searched[0]).toContain("Old Tapes Night");
  expect(searched[0]).toContain("VHS");
  expect(searched.at(-1)).toContain("Mike");
  expect(searched.at(-1)).toContain("Jay");
  expect(searched.length).toBeLessThanOrEqual(3);
  expect(found.synopsis).toContain("VHS");
  expect(JSON.stringify(found)).not.toContain("words from the video");
});

test("a name of this home said in the room is never searched", async () => {
  const { deps, searched } = fake([{ names: ["Sage", "Mike"], titles: [], clues: ["Nova said dinner"] }]);
  await investigate(input, deps);
  expect(searched.join(" ")).toContain("Mike");
  expect(searched.join(" ")).not.toContain("Sage");
  expect(searched.join(" ")).not.toContain("Nova");
  expect(withoutHousehold(["Sagebrush Trail"], ["Sage"])).toEqual(["Sagebrush Trail"]);
});

test("a private screen listens to nothing and searches nothing", async () => {
  const { deps, searched, clips } = fake([], { classify: async () => "private" });
  const found = await investigate(input, deps);
  expect(found.screen).toBe("private");
  expect(searched).toEqual([]);
  expect(clips()).toBe(0);
});

test("a heard name is only searchable with a media screen", () => {
  expect(buildOutboundQuery([{ kind: "media_name", text: "Mike" }])).toBeNull();
  expect(buildOutboundQuery([{ kind: "media_name", text: "Mike", screen: "media" }])).toBe("Mike");
  expect(buildOutboundQuery([{ kind: "person", text: "Mike", screen: "media" }])).toBeNull();
});

test("a clip Home asked for reaches the asker, from that robot only", async () => {
  let requestId = "";
  const waiting = requestDialogueClip("device-1", ((_d: string, _c: string, payload: { request_id: string }) => { requestId = payload.request_id; }) as never);
  expect(takeDialogueClip("device-2", requestId, clip)).toBe(false);
  expect(takeDialogueClip("device-1", requestId, clip)).toBe(true);
  expect(await waiting).toEqual(clip);
});

test("a child is refused before anything is looked at", async () => {
  const said = await investigateInChat({ actor: {} as never, band: "child", title: "", camera: "", deviceId: null, conversationId: "c", temporary: false });
  expect(said).toContain("adult");
});

test("a robot in a voice conversation is asked over that connection", async () => {
  const sent: { name: string; request_id: string }[] = [];
  const unlink = registerClipLink("device-3", (message) => sent.push(message));
  const waiting = requestDialogueClip("device-3", (() => { throw new Error("the event stream must not be used"); }) as never);
  expect(sent[0]?.name).toBe("send_clip");
  expect(takeDialogueClip("device-3", sent[0]!.request_id, clip)).toBe(true);
  expect(await waiting).toEqual(clip);
  unlink();
});
