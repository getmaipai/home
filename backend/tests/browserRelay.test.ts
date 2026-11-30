// HOME-BROWSER-02: the relay's rules, alone.
import { describe, expect, test } from "bun:test";
import { stateAllowed, MAX_CLIP_CHARS, BACKPRESSURE_BYTES, frameAllowed, InputLimiter, inputAllowed, MAX_FRAME_BYTES, MAX_INPUT_BYTES, MAX_INPUT_PER_SECOND, OnePerPerson, sameHostOrigin, upstreamAddress } from "@/lib/browserRelay";

describe("origin", () => {
  test("only the page's own host may open the relay", () => {
    expect(sameHostOrigin("http://home.example:8787", "home.example:8787")).toBe(true);
    expect(sameHostOrigin("https://evil.example", "home.example:8787")).toBe(false);
    expect(sameHostOrigin(undefined, "home.example:8787")).toBe(false);
    expect(sameHostOrigin("not a url", "home.example:8787")).toBe(false);
  });
});

describe("input from the page", () => {
  test("only the three kinds, small, as JSON", () => {
    expect(inputAllowed('{"t":"pointer","type":"down","x":1,"y":2}')).toBe(true);
    for (const kind of ["back", "forward", "reload", "stop"]) expect(inputAllowed(`{"t":"${kind}"}`)).toBe(true);
    expect(inputAllowed('{"t":"resize","width":900,"height":600}')).toBe(true);
    expect(inputAllowed('{"t":"video","on":true}')).toBe(true); // H.264 video instead of JPEG (BROWSER-16); video frames are binary and pass down like pictures
    expect(inputAllowed('{"t":"keyframe"}')).toBe(true); // the page lost frames and wants a new key frame
    expect(inputAllowed('{"t":"audio","on":true}')).toBe(true); // sound on or off (BROWSER-14); sound frames and the answer come down as ordinary frames and state
    expect(inputAllowed('{"t":"key","type":"char","key":"a","text":"a"}')).toBe(true);
    expect(inputAllowed('{"t":"nav","url":"https://example.com/"}')).toBe(true);
    expect(inputAllowed('{"t":"eval","code":"1"}')).toBe(false);
    expect(inputAllowed("not json")).toBe(false);
    expect(inputAllowed(`{"t":"nav","url":"${"x".repeat(MAX_INPUT_BYTES)}"}`)).toBe(false);
  });
  test("the clipboard bridge: paste carries up to the cap, copy and cut are small, and any other kind keeps the small limit", () => {
    expect(inputAllowed(JSON.stringify({ t: "paste", text: "hello\nworld" }))).toBe(true);
    expect(inputAllowed(JSON.stringify({ t: "paste", text: "x".repeat(MAX_CLIP_CHARS) }))).toBe(true);
    expect(inputAllowed(JSON.stringify({ t: "paste", text: "x".repeat(MAX_CLIP_CHARS + 1) }))).toBe(false);
    expect(inputAllowed(JSON.stringify({ t: "paste", text: 5 }))).toBe(false);
    expect(inputAllowed(JSON.stringify({ t: "paste", text: "\n".repeat(MAX_CLIP_CHARS) }))).toBe(true); // escaped newlines double the message, not the text
    expect(inputAllowed('{"t":"copy","id":1}')).toBe(true);
    expect(inputAllowed('{"t":"cut","id":2}')).toBe(true);
    expect(inputAllowed(`{"t":"key","type":"char","key":"a","pad":"${"x".repeat(MAX_INPUT_BYTES)}"}`)).toBe(false);
  });
  test("what comes down: state stays small, a clip answer may carry the selection, nothing else may", () => {
    expect(stateAllowed('{"t":"state","controller":"person","address":"https://a/"}')).toBe(true);
    expect(stateAllowed(`{"t":"state","address":"${"x".repeat(5000)}"}`)).toBe(false);
    expect(stateAllowed(JSON.stringify({ t: "clip", id: 1, text: "x".repeat(MAX_CLIP_CHARS) }))).toBe(true);
    expect(stateAllowed(JSON.stringify({ t: "clip", id: 1, text: "x".repeat(MAX_CLIP_CHARS + 1) }))).toBe(false);
    expect(stateAllowed(JSON.stringify({ t: "video", state: "on", pad: "x".repeat(5000) }))).toBe(false);
  });
  test("a socket may send 120 messages in a second and the extra are dropped, then it recovers", () => {
    let now = 0; const limiter = new InputLimiter(MAX_INPUT_PER_SECOND, () => now);
    let allowed = 0; for (let i = 0; i < 300; i++) if (limiter.allow()) allowed++;
    expect(allowed).toBe(MAX_INPUT_PER_SECOND);
    now += 1000;
    expect(limiter.allow()).toBe(true);
  });
});

describe("pictures to the page", () => {
  test("a frame over 3 MB is dropped, and frames are dropped while the page is backed up", () => {
    expect(frameAllowed(MAX_FRAME_BYTES, 0)).toBe(true);
    expect(frameAllowed(MAX_FRAME_BYTES + 1, 0)).toBe(false);
    expect(frameAllowed(1000, BACKPRESSURE_BYTES)).toBe(false);
    expect(frameAllowed(1000, BACKPRESSURE_BYTES - 1)).toBe(true);
  });
});

describe("the Stack's address and one socket per person", () => {
  test("http becomes ws and the id is encoded", () => {
    expect(upstreamAddress("http://127.0.0.1:8770/", "person-abcd1234")).toBe("ws://127.0.0.1:8770/stack/v1/browser/sessions/person-abcd1234/stream");
  });
  test("a second claim closes the first; releasing the first after that does not release the second", () => {
    const registry = new OnePerPerson(); let firstClosed = 0; let secondClosed = 0;
    const releaseFirst = registry.claim("p1", () => { firstClosed++; });
    registry.claim("p1", () => { secondClosed++; });
    expect(firstClosed).toBe(1);
    releaseFirst();
    expect(registry.has("p1")).toBe(true);
    expect(secondClosed).toBe(0);
  });
});

import { frameKindAllowed as mediaFrameAllowed, MEDIA_BEHIND_BYTES } from "@/lib/browserRelay";
describe("relay backpressure by kind of frame (BROWSER-17)", () => {
  const video = (key: boolean, size = 5000): Uint8Array => { const b = new Uint8Array(size); b[0] = 0x56; b[1] = key ? 1 : 0; return b; };
  const audio = (): Uint8Array => { const b = new Uint8Array(200); b[0] = 0x41; return b; };
  const jpeg = (): Uint8Array => { const b = new Uint8Array(100_000); b[0] = 0xff; b[1] = 0xd8; return b; };
  test("a link that is behind drops delta video and JPEG early, so the picture catches up instead of lagging seconds", () => {
    expect(mediaFrameAllowed(video(false), 0)).toBe(true);
    expect(mediaFrameAllowed(video(false), MEDIA_BEHIND_BYTES + 1)).toBe(false);
    expect(mediaFrameAllowed(jpeg(), MEDIA_BEHIND_BYTES + 1)).toBe(false);
  });
  test("a key frame is kept a little longer, because the page waits for one after a drop", () => {
    expect(mediaFrameAllowed(video(true), MEDIA_BEHIND_BYTES + 1)).toBe(true);
    expect(mediaFrameAllowed(video(true), MEDIA_BEHIND_BYTES * 3)).toBe(false);
  });
  test("sound is dropped only when the socket is far behind", () => {
    expect(mediaFrameAllowed(audio(), MEDIA_BEHIND_BYTES * 3)).toBe(true);
    expect(mediaFrameAllowed(audio(), 6_000_001)).toBe(false);
  });
  test("a frame over the size limit is dropped whatever it is", () => {
    expect(mediaFrameAllowed(video(true, 3_000_001), 0)).toBe(false);
  });
});

import { MediaRelayGate } from "@/lib/browserRelay";
describe("MediaRelayGate (BROWSER-18)", () => {
  const frame = (kind: "key" | "delta" | "audio" | "jpeg"): Uint8Array => { const b = new Uint8Array(3000); if (kind === "audio") b[0] = 0x41; else if (kind === "jpeg") { b[0] = 0xff; b[1] = 0xd8; } else { b[0] = 0x56; b[1] = kind === "key" ? 1 : 0; } return b; };
  test("after a delta frame is dropped, the deltas that follow are dropped too (they would only break the picture) until a key frame passes", () => {
    const gate = new MediaRelayGate();
    expect(gate.allow(frame("delta"), 0)).toBe(true);
    expect(gate.allow(frame("delta"), MEDIA_BEHIND_BYTES + 1)).toBe(false);
    expect(gate.allow(frame("delta"), 0)).toBe(false); // the socket has caught up, but this one refers to a frame that was dropped
    expect(gate.allow(frame("delta"), 0)).toBe(false);
    expect(gate.allow(frame("key"), 0)).toBe(true);
    expect(gate.allow(frame("delta"), 0)).toBe(true);
  });
  test("a dropped key frame also holds the deltas back, sound and JPEG are not affected by it", () => {
    const gate = new MediaRelayGate();
    expect(gate.allow(frame("key"), MEDIA_BEHIND_BYTES * 3 + 1)).toBe(false);
    expect(gate.allow(frame("delta"), 0)).toBe(false);
    expect(gate.allow(frame("audio"), 0)).toBe(true);
    expect(gate.allow(frame("jpeg"), 0)).toBe(true);
    expect(gate.allow(frame("key"), 0)).toBe(true);
  });
});
