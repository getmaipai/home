import { describe, expect, test, mock, afterEach, beforeEach } from "bun:test";
import { LocalRuntimeCore } from "@assistant-ui/core/internal";
import { takeCarry } from "@/apps/chat/chatCarry";
import type { ChatModelAdapter, ChatModelRunOptions, ChatModelRunResult, PendingAttachment, ThreadMessage } from "@assistant-ui/react";
import { createChatModelAdapter, stripThinking, type ChatModelAdapterDeps } from "@/apps/chat/chatModelAdapter";
import { resetPickStore, setPick } from "@/shell/composer/composerPick";
import { ChatTurnError } from "@/apps/chat/chatTurnError";
import { ApiError } from "@/lib/api";
import { failureLine } from "@maipai/home-backend/src/lib/failureCopy";
import { SHOWCASE_BLOCKS } from "@maipai/home-backend/src/lib/uiFixtureBlocks";
import { galleryBlockFor } from "@maipai/home-backend/src/lib/answerImages/gallery";
import { createLocalImageAttachmentAdapter, clearStagedImageAttachments } from "@/apps/chat/localImageAttachmentAdapter";
import { FakeAudioContext, fakeWavBody } from "../../../tests/fakeAudioContext";
import { __resetPlaybackContextForTests } from "@/lib/voice/playbackContext";
import { SentenceSpeechScheduler } from "@/lib/sentenceSpeechScheduler";
import { assistantStreamBody as ndjsonStream, staggeredAssistantStreamBody as staggeredNdjsonStream, ASSISTANT_STREAM_HEADERS } from "../../../tests/assistantStreamBody";

afterEach(() => {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = undefined;
  __resetPlaybackContextForTests();
  clearStagedImageAttachments();
});

// `ChatModelAdapter.run()`'s own return type is a union with a plain
// Promise branch (a one-shot, non-streaming adapter shape this one never
// uses), which `for await` can't statically iterate - createChatModelAdapter
// always returns the AsyncGenerator branch, so every test here narrows to it.
function runAdapter(adapter: ChatModelAdapter, options: ChatModelRunOptions): AsyncGenerator<ChatModelRunResult, void> {
  return adapter.run(options) as AsyncGenerator<ChatModelRunResult, void>;
}

function fakeUserMessage(text: string): Extract<ThreadMessage, { role: "user" }> {
  return {
    id: "msg-1",
    createdAt: new Date("2026-09-05T00:00:00.000Z"),
    role: "user",
    content: [{ type: "text", text }],
    attachments: [],
    metadata: { custom: {} },
  };
}

function stubEnvironment(streamBody: ReadableStream<Uint8Array> | (() => Promise<never>), additionalStreams: ReadableStream<Uint8Array>[] = []) {
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  const originalFetch = globalThis.fetch;
  const ttsCalls: string[] = [];
  const ttsBodies: Array<{ text?: string; turn_id?: string; generation?: number }> = [];
  const turnBodies: unknown[] = [];
  const imageUploads: FormData[] = [];
  const turnAccepts: (string | null)[] = [];
  let turnCalls = 0;
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/attachments/upload-audio")) {
      imageUploads.push(init?.body as FormData);
      return Promise.resolve(new Response(JSON.stringify({ audio: { id: "audio-file123", name: "song.m4a", media_type: "audio/mp4", duration_ms: 9000 } }), { status: 201, headers: { "content-type": "application/json" } }));
    }
    if (url.includes("/api/attachments/upload")) {
      imageUploads.push(init?.body as FormData);
      return Promise.resolve(new Response(JSON.stringify({ conversation_id: "conv-images", turn_id: "turn-image", image: { id: "file-image123", name: "photo.png", width: 12, height: 8, media_type: "image/jpeg" } }), { status: 201, headers: { "content-type": "application/json" } }));
    }
    if (url.includes("/api/turn/stream")) {
      turnBodies.push(JSON.parse(String(init?.body ?? "{}")));
      turnAccepts.push(new Headers(init?.headers).get("accept"));
      if (typeof streamBody === "function") return streamBody();
      const call = turnCalls++;
      const body = call === 0 ? streamBody : additionalStreams[call - 1] ?? streamBody;
      return Promise.resolve(new Response(body, { status: 200, headers: ASSISTANT_STREAM_HEADERS }));
    }
    if (url.includes("/api/tts")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { text?: string; turn_id?: string; generation?: number };
      ttsCalls.push(body.text ?? "");
      ttsBodies.push(body);
      return Promise.resolve(new Response(fakeWavBody().buffer as ArrayBuffer, { status: 200, headers: { "content-type": "audio/wav" } }));
    }
    return Promise.reject(new Error(`unstubbed fetch: ${url}`));
  }) as unknown as typeof fetch;
  return {
    ttsCalls,
    ttsBodies,
    turnBodies,
    imageUploads,
    turnAccepts,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

async function collect(messages: ThreadMessage[], abortSignal = new AbortController().signal, _legacyBanner?: unknown, getModel?: () => string | undefined, onArtifactReady?: (artifactId: string) => void, onConnection?: (state: { phase: "online" | "dropped" | "reconnecting" | "resumed"; attempt?: number; resumedTokens?: number }) => void, overrides: Partial<ChatModelAdapterDeps> = {}): Promise<{ yields: ChatModelRunResult[]; error?: unknown }> {
  const adapter = createChatModelAdapter({
    consumeThinking: () => false,
    consumeSupersedes: () => undefined,
    turnSchedulerRef: { current: null },
    getModel,
    onArtifactReady,
    onConnection,
    ...overrides,
  });
  const options = { messages, runConfig: {}, abortSignal, context: {}, unstable_getMessage: () => messages[messages.length - 1]! } as unknown as ChatModelRunOptions;
  const yields: ChatModelRunResult[] = [];
  try {
    for await (const r of runAdapter(adapter, options)) yields.push(r);
  } catch (error) {
    return { yields, error };
  }
  return { yields };
}

function lastText(yields: ChatModelRunResult[]): string | undefined {
  const last = yields[yields.length - 1];
  const part = last?.content?.[0];
  return part && part.type === "text" ? part.text : undefined;
}

const SAFETY = { flagged: false, categories: [], action: "allow" as const, notify_parent: false, matched_signals: [], checked_at: "2026-09-04T00:00:00.000Z" };

describe("regenerate model override", () => {
  async function runWithBand(ageBand: "adult" | "child" | "teen") {
    const env = stubEnvironment(ndjsonStream([
      { type: "done", value: { turn_id: "turn-regen", reply: { text: "Again." }, source: "model", safety: SAFETY } },
    ]));
    try {
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        getModel: () => ageBand === "adult" ? "composer-model" : undefined,
        getAgeBand: () => ageBand,
      });
      const messages = [fakeUserMessage("hi")];
      const options = { messages, runConfig: { custom: { model: "regenerated-model" } }, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0] } as unknown as ChatModelRunOptions;
      for await (const result of runAdapter(adapter, options)) { void result; }
      return env.turnBodies[0] as { model?: string };
    } finally { env.restore(); }
  }

  test("uses the regenerate Element's per-run model for an adult", async () => {
    expect(await runWithBand("adult")).toMatchObject({ model: "regenerated-model" });
  });
  test.each(["child", "teen"] as const)("ignores per-run model choice for a %s", async (band) => {
    expect(await runWithBand(band)).not.toHaveProperty("model");
  });
});

describe("ambient side chat age band", () => {
  test("a child side chat uses the shared chat turn route and conversation id", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "done", value: { turn_id: "turn-side-child", reply: { text: "Hello." }, source: "model", safety: SAFETY } },
    ]));
    const getAgeBand = mock(() => "child" as const);
    try {
      await collect([fakeUserMessage("hello")], undefined, undefined, undefined, undefined, undefined, {
        getAgeBand,
        getConversationId: async () => "side-child-conversation",
      });
      expect(getAgeBand).toHaveBeenCalled();
      expect(env.turnBodies[0]).toMatchObject({ surface: "chat", conversation_id: "side-child-conversation", text: "hello" });
    } finally { env.restore(); }
  });
});

describe("TRYIT-01 pinned draft", () => {
  test("sends the pinned id on the first request and omits it when unset", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "try-turn", reply: { text: "Hello." }, source: "model", safety: SAFETY } }]));
    try {
      await collect([fakeUserMessage("hi")], undefined, undefined, undefined, undefined, undefined, { getTryCompanionId: () => "draft-1" });
      expect((env.turnBodies[0] as { try_companion_id?: string }).try_companion_id).toBe("draft-1");
    } finally { env.restore(); }
    const normal = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "normal-turn", reply: { text: "Hello." }, source: "model", safety: SAFETY } }]));
    try {
      await collect([fakeUserMessage("hi")]);
      expect((normal.turnBodies[0] as { try_companion_id?: string }).try_companion_id).toBeUndefined();
    } finally { normal.restore(); }
  });
});

describe("companion mention request", () => {
  async function bodyFor(text: string) {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "turn-mention", reply: { text: "ok" }, source: "model", safety: SAFETY } }]));
    try {
      const message = fakeUserMessage(text);
      const result = await collect([message]);
      expect(result.error).toBeUndefined();
      return env.turnBodies[0] as Record<string, unknown>;
    } finally { env.restore(); }
  }

  test("sends a selected directive id and leaves unmatched @ text unstructured", async () => {
    expect(await bodyFor("Please ask :person[Rivet]{name=guest-rivet}")).toHaveProperty("mention_companion_id", "guest-rivet");
    expect(await bodyFor("Please email @Rivet")).not.toHaveProperty("mention_companion_id");
  });

  // CREATOR-05: a cast chip is its own mention type; a companion chip still means a one-turn guest and a cast chip never makes a persona answer.
  test("a cast chip sends structured mentions and no companion; a companion chip still sends only the guest", async () => {
    const cast = await bodyFor("A picture of :cast[Marlow Fox]{name=cast:msub-abc123def} at the beach");
    expect(cast).toHaveProperty("mentions", [{ id: "msub-abc123def", type: "cast" }]);
    expect(cast).not.toHaveProperty("mention_companion_id");
    expect(cast.text).toBe("A picture of @Marlow Fox at the beach");
    const guest = await bodyFor("Please ask :person[Rivet]{name=guest-rivet}");
    expect(guest).toHaveProperty("mention_companion_id", "guest-rivet");
    expect(guest).not.toHaveProperty("mentions");
    const both = await bodyFor(":person[Rivet]{name=guest-rivet} draw :cast[Marlow Fox]{name=cast:msub-abc123def} and :cast[Marlow Fox]{name=cast:msub-abc123def}");
    expect(both).toMatchObject({ mention_companion_id: "guest-rivet", mentions: [{ id: "msub-abc123def", type: "cast" }] });
    expect(await bodyFor("Please email @Marlow")).not.toHaveProperty("mentions");
    expect(await bodyFor("a cast chip without the prefix :cast[X]{name=msub-1}")).not.toHaveProperty("mentions");
  });

  async function retryBody(answeredBy: { companion_id: string } | null, current: boolean) {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "turn-retry-speaker", reply: { text: "Again" }, source: "model", safety: SAFETY } }]));
    try {
      const user = fakeUserMessage("original question");
      await collect([user], undefined, undefined, undefined, undefined, undefined, { consumeRetryWithCurrentCompanion: () => current, findReplacedSpeaker: () => answeredBy?.companion_id });
      return env.turnBodies[0] as Record<string, unknown>;
    } finally { env.restore(); }
  }

  test("retry reload requests its original companion even when it differs from the conversation pick", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "turn-retry-speaker", reply: { text: "Again" }, source: "model", safety: SAFETY } }]));
    try {
      const user = fakeUserMessage("original question");
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, getConversationId: async () => "conv-1", findReplacedSpeaker: () => "original-companion" });
      const options = { messages: [user], unstable_parentId: "user-1", unstable_assistantMessageId: "new-reply", runConfig: {}, abortSignal: new AbortController().signal, context: {} } as unknown as ChatModelRunOptions;
      for await (const result of runAdapter(adapter, options)) void result;
      expect(env.turnBodies[0]).toMatchObject({ mention_companion_id: "original-companion" });
    } finally { env.restore(); }
  });

  test("the reply's voice is tagged with the id of the message it speaks", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "turn-voice-id", reply: { text: "Hello" }, source: "model", safety: SAFETY } }]));
    try {
      const turnSchedulerRef: { current: { messageId?: string } | null } = { current: null };
      const user = fakeUserMessage("hi");
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: turnSchedulerRef as never, getConversationId: async () => "conv-1" });
      const options = { messages: [user], unstable_parentId: "user-1", unstable_assistantMessageId: "reply-7", runConfig: {}, abortSignal: new AbortController().signal, context: {} } as unknown as ChatModelRunOptions;
      for await (const result of runAdapter(adapter, options)) void result;
      expect(turnSchedulerRef.current?.messageId).toBe("reply-7");
    } finally { env.restore(); }
  });

  test("retry for the current speaker and old replies without answered_by send no mention", async () => {
    expect(await retryBody({ companion_id: "current-companion" }, false)).not.toHaveProperty("mention_companion_id");
    expect(await retryBody(null, false)).not.toHaveProperty("mention_companion_id");
  });

  test("retry with current companion consumes the one-shot override", async () => {
    expect(await retryBody({ companion_id: "original-companion" }, true)).not.toHaveProperty("mention_companion_id");
  });

});

describe("assistant-ui reload speaker lookup", () => {
  let thread: ReturnType<LocalRuntimeCore["threads"]["getMainThreadRuntimeCore"]> | undefined;
  let env: ReturnType<typeof stubEnvironment> | undefined;
  const adapter = createChatModelAdapter({
    consumeThinking: () => false,
    consumeSupersedes: () => undefined,
    turnSchedulerRef: { current: null },
    getConversationId: async () => "conv-retry",
    findReplacedSpeaker: ({ parentId, newMessageId }) => {
      const entry = thread?.export().messages.filter((item) => item.parentId === parentId && item.message.role === "assistant" && item.message.id !== newMessageId).at(-1);
      const answeredBy = entry?.message.role === "assistant" ? entry.message.metadata.custom.answered_by as { companion_id?: string } | null | undefined : undefined;
      return answeredBy?.companion_id;
    },
  });
  beforeEach(() => {
    env = stubEnvironment(
      ndjsonStream([{ type: "done", value: { turn_id: "turn-original", reply: { text: "First reply" }, source: "model", safety: SAFETY } }]),
      [ndjsonStream([{ type: "done", value: { turn_id: "turn-retried", reply: { text: "Second reply" }, source: "model", safety: SAFETY } }])],
    );
  });
  afterEach(() => { env?.restore(); env = undefined; thread?.detach(); thread = undefined; });

  test("real local runtime reload sends the replaced sibling reply's speaker", async () => {
    const core = new LocalRuntimeCore({ adapters: { chatModel: adapter } }, undefined);
    thread = core.threads.getMainThreadRuntimeCore();
    const user = { ...fakeUserMessage("original question"), id: "user-parent" };
    await thread.append({ ...user, parentId: null, sourceId: null, runConfig: {} } as never);
    const repository = thread.export();
    const originalReply = repository.messages.find((item) => item.message.role === "assistant")!;
    thread.import({ ...repository, messages: repository.messages.map((item) => item.message.id === originalReply.message.id && item.message.role === "assistant" ? { ...item, message: { ...item.message, metadata: { ...item.message.metadata, custom: { ...item.message.metadata.custom, answered_by: { companion_id: "speaker-x", name: "Speaker X", via: "conversation" } } } } } : item) });
    await thread.startRun({ parentId: "user-parent", sourceId: originalReply.message.id, runConfig: {} });
    expect(env!.turnBodies[1]).toMatchObject({ mention_companion_id: "speaker-x" });
  });
});

describe("stripThinking", () => {
  test("removes a <think> block ahead of the real answer", () => {
    expect(stripThinking("<think>let me work this out</think>The answer is 42.")).toBe("The answer is 42.");
  });

  test("passes plain text through unchanged", () => {
    expect(stripThinking("The capital of France is Paris.")).toBe("The capital of France is Paris.");
  });

  test("a reasoning-only reply (nothing after </think>) never re-surfaces the raw block", () => {
    const result = stripThinking("<think>thinking forever and never answering</think>");
    expect(result).not.toContain("<think>");
    expect(result).not.toContain("thinking forever");
  });

  // Issue #20: a reply can end (stream truncated, hit a token limit, a
  // backend crash) while still inside an UNCLOSED think block - the
  // regex requires a matching </think>, finds none, and the raw
  // reasoning used to be shown verbatim in the chat bubble.
  test("an unclosed <think> block (stream cut off mid-reasoning) never leaks the raw tag or reasoning", () => {
    const result = stripThinking("<think>reasoning about the answer here");
    expect(result).not.toContain("<think>");
    expect(result).not.toContain("reasoning about the answer");
    expect(result).toBe("MaiPai thought about it but didn't give a final answer. Try asking again.");
  });

  test("real text before an unclosed <think> block is kept, only the trailing reasoning is dropped", () => {
    const result = stripThinking("Here's what I know so far.<think>reasoning about the rest");
    expect(result).toBe("Here's what I know so far.");
  });
});

describe("sent image transport", () => {
  // UPLOAD-IMG-02 (review finding): a reopened chat rebuilds a sent picture
  // from the hub's store (chatHistoryAdapter.ts) with no File. "Try again"
  // or an edit of that message must still run the turn, never fail with
  // "attach it again", and must not try to upload the stored copy.
  test("a picture rebuilt from history is not re-uploaded and the retry still runs", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "Here is another answer." },
      { type: "done", value: { turn_id: "turn-retry1", reply: { text: "Here is another answer." }, source: "model", safety: SAFETY } },
    ]));
    const message = {
      ...fakeUserMessage("this is my new robot"),
      attachments: [{ id: "file-robot0001", type: "image", name: "robot.jpg", contentType: "image/jpeg", status: { type: "complete" as const }, content: [{ type: "image" as const, image: "/api/attachments/file-robot0001?v=full&conversation_id=conv-images", filename: "robot.jpg" }] }],
    };
    try {
      const result = await collect([message as unknown as ThreadMessage]);
      expect(result.error).toBeUndefined();
      expect(lastText(result.yields)).toContain("Here is another answer.");
      expect(env.imageUploads).toHaveLength(0);
      expect(env.turnBodies).toHaveLength(1);
      expect((env.turnBodies[0] as { images?: unknown }).images).toBeUndefined();
    } finally {
      env.restore();
    }
  });

  test("uploads the image first and sends only additive id metadata in the turn body", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "I can help with the picture." },
      { type: "done", value: { turn_id: "turn-image", reply: { text: "I can help with the picture." }, source: "model", safety: SAFETY } },
    ]));
    const adapter = createLocalImageAttachmentAdapter();
    const pending = await adapter.add({ file: new File(["image bytes"], "photo.png", { type: "image/png" }) });
    const complete = await adapter.send(pending as PendingAttachment);
    const message = {
      ...fakeUserMessage("What is in this?"),
      attachments: [{ ...complete, type: "image", status: { type: "complete" as const } }],
    };
    try {
      const result = await collect([message as unknown as ThreadMessage]);
      expect(result.error).toBeUndefined();
      expect(env.imageUploads).toHaveLength(1);
      expect((env.imageUploads[0]!.get("file") as File).name).toBe("photo.png");
      expect(env.turnBodies[0]).toMatchObject({
        conversation_id: "conv-images",
        turn_id: expect.stringMatching(/^turn-[a-z0-9]{8,40}$/),
        images: [{ id: "file-image123", name: "photo.png", width: 12, height: 8, media_type: "image/jpeg" }],
      });
      expect(JSON.stringify(env.turnBodies[0])).not.toContain("data:");
    } finally {
      await adapter.remove(pending as PendingAttachment);
      env.restore();
    }
  });

  test("uploads staged audio before sending its returned metadata", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "turn-audio", reply: { text: "I can help." }, source: "model", safety: SAFETY } }]));
    const adapter = createLocalImageAttachmentAdapter();
    const pending = await adapter.add({ file: new File(["audio bytes"], "song.m4a", { type: "audio/mp4" }) }) as PendingAttachment;
    const complete = await adapter.send(pending);
    try {
      const result = await collect([{ ...fakeUserMessage("Make it reggae"), attachments: [complete] } as unknown as ThreadMessage]);
      expect(result.error).toBeUndefined();
      expect(env.imageUploads).toHaveLength(1);
      expect((env.imageUploads[0]!.get("turn_id") as string)).toMatch(/^turn-/);
      expect(env.turnBodies[0]).toMatchObject({ audio: [{ id: "audio-file123", name: "song.m4a", media_type: "audio/mp4", duration_ms: 9000 }] });
    } finally { await adapter.remove(pending); env.restore(); }
  });

  test("a failed audio upload prevents the turn request", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "done", value: { turn_id: "turn-audio", reply: { text: "unused" }, source: "model", safety: SAFETY } }]));
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL) => String(input).includes("upload-audio")
      ? Promise.resolve(new Response("{\"error\":\"Add one audio file under 40 MB: mp3, m4a, wav, aac, ogg or flac.\"}", { status: 413 }))
      : Promise.reject(new Error("turn should not be sent"))) as unknown as typeof fetch;
    const adapter = createLocalImageAttachmentAdapter();
    const pending = await adapter.add({ file: new File(["audio bytes"], "song.mp3", { type: "audio/mpeg" }) }) as PendingAttachment;
    const complete = await adapter.send(pending);
    try {
      const result = await collect([{ ...fakeUserMessage("Remove vocals"), attachments: [complete] } as unknown as ThreadMessage]);
      expect(result.error).toBeInstanceOf(Error);
      expect((result.error as Error).message).toContain("Add one audio file under 40 MB");
    } finally { await adapter.remove(pending); globalThis.fetch = originalFetch; env.restore(); }
  });
});

// ATT-01, live finding 2026-09-22: SimpleTextAttachmentAdapter (assistant-ui's
// own, composerAddMenu.tsx's text/Markdown path) resolves a document
// attachment's content onto message.attachments[i].content, a separate
// array from message.content (the typed text) - lastUserText() only
// ever read the latter, so an attached text file's own content silently
// never reached the model, even though the attach-and-send itself
// succeeded with no error at all.
describe("document attachment content", () => {
  test("a PDF rides as an additive document_attachments payload on the actual turn request", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "Read." },
      { type: "done", value: { turn_id: "turn-pdf", reply: { text: "Read." }, source: "model", safety: SAFETY } },
    ]));
    const fileAdapter = createLocalImageAttachmentAdapter();
    const pending = await fileAdapter.add({ file: new File(["pdf bytes"], "notes.pdf", { type: "application/pdf" }) });
    try {
      const message = { ...fakeUserMessage("summarize"), attachments: [{ ...pending, type: "file", status: { type: "complete" as const } }] };
      await collect([message as unknown as ThreadMessage]);
      expect(env.turnBodies[0]).toMatchObject({
        text: "summarize",
        document_attachments: [{ name: "notes.pdf", media_type: "application/pdf", data: "data:application/pdf;base64,cGRmIGJ5dGVz" }],
      });
    } finally {
      await fileAdapter.remove(pending as PendingAttachment);
      env.restore();
    }
  });

  test("attaching a text file and sending delivers the turn - its own content rides along in the outgoing text", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "Noted." },
      { type: "done", value: { turn_id: "turn-att1", reply: { text: "Noted." }, source: "model", safety: SAFETY } },
    ]));
    try {
      const message = {
        ...fakeUserMessage("what does this say"),
        attachments: [{
          id: "att-local-doc",
          type: "document",
          name: "notes.txt",
          contentType: "text/plain",
          status: { type: "complete" as const },
          content: [{ type: "text" as const, text: '<attachment name="notes.txt">\nbuy milk\n</attachment>' }],
        }],
      };
      const result = await collect([message]);

      expect(result.error).toBeUndefined();
      expect(lastText(result.yields)).toBe("Noted.");
      expect(env.turnBodies[0]).toMatchObject({ text: 'what does this say\n\n<attachment name="notes.txt">\nbuy milk\n</attachment>' });
    } finally {
      env.restore();
    }
  });

  test.each(["child", "teen", "adult"] as const)("a %s reply quote folds into the same outgoing text", async (ageBand) => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "Here is more detail." },
      { type: "done", value: { turn_id: "turn-quote", reply: { text: "Here is more detail." }, source: "model", safety: SAFETY } },
    ]));
    try {
      const message = {
        ...fakeUserMessage("Can you explain that?"),
        metadata: { custom: { quote: { text: "first quoted line\nsecond quoted line", messageId: "msg-previous" } } },
        attachments: [{
          id: "att-quote-text",
          type: "document",
          name: "notes.txt",
          contentType: "text/plain",
          status: { type: "complete" as const },
          content: [{ type: "text" as const, text: "<attachment name=\"notes.txt\">\nsource text\n</attachment>" }],
        }],
      };
      const result = await collect([message], undefined, undefined, undefined, undefined, undefined, { getAgeBand: () => ageBand });

      expect(result.error).toBeUndefined();
      expect(env.turnBodies[0]).toMatchObject({ text: "> first quoted line\n> second quoted line\n\nCan you explain that?\n\n<attachment name=\"notes.txt\">\nsource text\n</attachment>" });
      expect(env.turnBodies[0]).not.toHaveProperty("quote");
    } finally {
      env.restore();
    }
  });

  test("spoken turns keep their transcript and do not fold a written quote into it", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "I heard you." },
      { type: "done", value: { turn_id: "turn-spoken-quote", reply: { text: "I heard you." }, source: "model", safety: SAFETY } },
    ]));
    try {
      const message = {
        ...fakeUserMessage("Tell me more"),
        metadata: { custom: { quote: { text: "quoted text from chat", messageId: "msg-previous" } } },
      };
      await collect([message], undefined, undefined, undefined, undefined, undefined, { consumeSpoken: () => true, speakReplies: false });

      expect(env.turnBodies[0]).toMatchObject({ text: "Tell me more", spoken: true });
      expect(JSON.stringify(env.turnBodies[0])).not.toContain("quoted text from chat");
    } finally {
      env.restore();
    }
  });

  test("an Incognito quote uses the same folded text and temporary turn flag", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "A temporary answer." },
      { type: "done", value: { turn_id: "turn-quote-incognito", reply: { text: "A temporary answer." }, source: "model", safety: SAFETY } },
    ]));
    try {
      const message = {
        ...fakeUserMessage("What does that mean?"),
        metadata: { custom: { quote: { text: "a selected sentence", messageId: "msg-previous" } } },
      };
      await collect([message], undefined, undefined, undefined, undefined, undefined, { consumeTemporary: () => true });

      expect(env.turnBodies[0]).toMatchObject({ text: "> a selected sentence\n\nWhat does that mean?", temporary: true });
      expect(env.turnBodies[0]).not.toHaveProperty("quote");
    } finally {
      env.restore();
    }
  });

  test("no attachment: the outgoing text is exactly the typed text, unchanged", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "Hi." },
      { type: "done", value: { turn_id: "turn-att2", reply: { text: "Hi." }, source: "model", safety: SAFETY } },
    ]));
    try {
      await collect([fakeUserMessage("hello")]);
      expect(env.turnBodies[0]).toMatchObject({ text: "hello" });
    } finally {
      env.restore();
    }
  });
});

describe("createChatModelAdapter streaming", () => {
  test("turn_meta yields the pinned speaker metadata before any delta", async () => {
    const speaker = { companion_id: "rivet", name: "Rivet", look: "look1", via: "conversation", portrait: "rivet/look1" };
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "c1", turn_id: "t1", answered_by: speaker },
      { type: "delta", text: "Hello" },
      { type: "done", value: { reply: { text: "Hello" }, source: "model", safety: SAFETY, answered_by: speaker, turn_id: "t1" } },
    ]));
    try {
      const { yields, error } = await collect([fakeUserMessage("Hi")]);
      expect(error).toBeUndefined();
      expect(yields[0]?.metadata?.custom?.answered_by).toEqual(speaker);
      expect(yields[0]?.content).toBeUndefined();
    } finally { env.restore(); }
  });
  test("the conversation's selected companion is on the reply from the first yield, before the server says who answers", async () => {
    const selected = { companion_id: "rivet", name: "Rivet", look: null, via: "conversation" as const, portrait: "rivet/look1" };
    // A stream that never starts: nothing from the server yet, as during an engine swap or a slow first token.
    const env = stubEnvironment(() => new Promise<never>(() => {}));
    try {
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, getSelectedSpeaker: () => selected });
      const messages = [fakeUserMessage("Hi")];
      const abort = new AbortController();
      const options = { messages, runConfig: {}, abortSignal: abort.signal, context: {}, unstable_getMessage: () => messages[0]! } as unknown as ChatModelRunOptions;
      const first = await runAdapter(adapter, options).next();
      abort.abort();
      expect(first.value?.metadata?.custom?.answered_by).toEqual(selected);
    } finally { env.restore(); }
  });
  test("the companion stays on the reply through every activity line, the first text and the finished reply", async () => {
    const selected = { companion_id: "rivet", name: "Rivet", look: null, via: "conversation" as const };
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "c1", turn_id: "t1" },
      { type: "status", stage: "lookup", text: "Looking that up." },
      { type: "spoken_cue", text: "One sec." },
      { type: "delta", text: "Hello" },
      { type: "done", value: { reply: { text: "Hello" }, source: "model", safety: SAFETY, turn_id: "t1" } },
    ]));
    try {
      const { yields } = await collect([fakeUserMessage("Hi")], undefined, undefined, undefined, undefined, undefined, { getSelectedSpeaker: () => selected });
      const withMetadata = yields.filter((y) => y.metadata?.custom !== undefined);
      expect(withMetadata.length).toBeGreaterThanOrEqual(4);
      for (const y of withMetadata) expect((y.metadata!.custom as { answered_by?: { companion_id: string } }).answered_by?.companion_id).toBe("rivet");
    } finally { env.restore(); }
  });
  test("the server's turn_meta speaker replaces the provisional one", async () => {
    const selected = { companion_id: "rivet", name: "Rivet", look: null, via: "conversation" as const };
    const answering = { companion_id: "bruno", name: "Bruno", look: null, via: "mention" as const };
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "c1", turn_id: "t1", answered_by: answering },
      { type: "delta", text: "Hello" },
      { type: "done", value: { reply: { text: "Hello" }, source: "model", safety: SAFETY, answered_by: answering, turn_id: "t1" } },
    ]));
    try {
      const { yields } = await collect([fakeUserMessage("Hi")], undefined, undefined, undefined, undefined, undefined, { getSelectedSpeaker: () => selected });
      expect(yields[0]?.metadata?.custom?.answered_by).toEqual(selected);
      expect(yields.find((y) => (y.metadata?.custom?.answered_by as { companion_id?: string } | undefined)?.companion_id === "bruno")).toBeTruthy();
    } finally { env.restore(); }
  });
  test("a failed done reply carries the admin-details marker into message metadata", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "done", value: { turn_id: "turn-failed-live", reply: { text: "That was too much text for me to read in one go. Try a shorter question." }, source: "plugin", failed_generation: true, safety: SAFETY } },
    ]));
    try {
      const { yields } = await collect([fakeUserMessage("find all of these")]);
      const last = yields.at(-1);
      expect(last?.metadata?.custom?.failedGeneration).toBe(true);
      expect(last?.metadata?.custom?.turnId).toBe("turn-failed-live");
      expect(JSON.stringify(last)).not.toContain("exceed_context_size_error");
    } finally {
      env.restore();
    }
  });

  test("sends the selected model on each turn request", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "delta", text: "Selected." },
      { type: "done", value: { reply: { text: "Selected." }, source: "model", safety: SAFETY } },
    ]));
    try {
      await collect([fakeUserMessage("hi there")], new AbortController().signal, () => {}, () => "llama-3.1-8b");
      expect(env.turnBodies[0]).toMatchObject({ model: "llama-3.1-8b" });
    } finally {
      env.restore();
    }
  });

  test("a sent message's reply text streams in and each sentence is spoken automatically", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "First sentence." },
        { type: "delta", text: " Second sentence." },
        { type: "done", value: { reply: { text: "First sentence. Second sentence." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("hi there")]);
      expect(lastText(yields)).toBe("First sentence. Second sentence.");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsCalls).toEqual(["First sentence.", "Second sentence."]);
    } finally {
      env.restore();
    }
  });

  test("sentence speech requests carry the live turn id and generation", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "c1", turn_id: "t-speech", resume_token: "r1" },
      { type: "signal", signal: {} as never, generation: 4 },
      { type: "delta", text: "First sentence." },
      { type: "done", value: { turn_id: "t-speech", reply: { text: "First sentence." }, source: "model", safety: SAFETY } },
    ]));
    try {
      await collect([fakeUserMessage("hi there")]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsBodies[0]).toMatchObject({ text: "First sentence.", turn_id: "t-speech", generation: 4 });
    } finally {
      env.restore();
    }
  });

  // A "spoken_cue" event (backend/src/wire.ts, 2026-09-05: fires at most
  // once when the model's own first token is genuinely slow) is spoken
  // but never yielded as message CONTENT - the whole reason it exists is
  // to fill dead air, not to become part of the message. Lane 11 item 1
  // added the one thing it's missing: a metadata-only yield that drives
  // the transient activity line (chatTurnActivity.ts), for the person who
  // can't hear it play.
  test("a spoken_cue plays before the real reply, sets the activity line, and is never yielded as content", async () => {
    const { stream, release } = staggeredNdjsonStream(
      [{ type: "spoken_cue", text: "One sec." }],
      [
        { type: "delta", text: "The real answer." },
        { type: "done", value: { reply: { text: "The real answer.", speech: "The real answer." }, source: "model", safety: SAFETY } },
      ],
    );
    const env = stubEnvironment(stream);
    const firstAnswer = mock(() => undefined);
    const cuePlayback = mock(() => undefined);
    try {
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        onFirstSentence: firstAnswer,
        onCuePlayback: cuePlayback,
      });
      const abortSignal = new AbortController().signal;
      const options = {
        messages: [fakeUserMessage("hi there")],
        runConfig: {},
        abortSignal,
        context: {},
        unstable_getMessage: () => fakeUserMessage("hi there"),
      } as unknown as ChatModelRunOptions;
      const yields: ChatModelRunResult[] = [];
      const done = (async () => {
        for await (const r of runAdapter(adapter, options)) yields.push(r);
      })();

      // Only the cue has arrived so far (the stream is staggered, still
      // holding restLines back) - one metadata-only yield (the activity
      // line), no content part at all.
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(yields).toHaveLength(1);
      expect(yields[0]?.content).toBeUndefined();
      expect(yields[0]?.metadata?.custom).toEqual({ activity: "One sec." });
      expect(env.ttsCalls).toEqual(["One sec."]);

      release();
      await done;
      expect(lastText(yields)).toBe("The real answer.");
      // The first real delta clears the activity line with its own
      // metadata-only yield (an empty custom bag), ahead of the content
      // yield right after it.
      expect(yields[1]).toEqual({ metadata: { custom: {} } });
      expect(yields[2]).toEqual({ content: [{ type: "text", text: "The real answer." }] });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsCalls).toEqual(["One sec.", "The real answer."]);
      expect(cuePlayback).toHaveBeenCalledTimes(1);
      expect(firstAnswer).toHaveBeenCalledTimes(1);
    } finally {
      env.restore();
    }
  });

  // THIN-5E: the server splits a reply's <think> spans into reasoning parts
  // (routes/turn.ts feedThinkSplit, covered by backend/tests/wellFormed.test.ts
  // and neutralizeThinkTags), so a text part never carries the tags and the
  // client no longer re-parses them. These keep the user-visible behaviours the
  // old in-adapter tag scanner protected, on the wire the chat now reads.
  test("a reasoning-only stretch yields no text part, so the working indicator stays up", async () => {
    const { stream, release } = staggeredNdjsonStream(
      [{ type: "reasoning", text: "reasoning about the" }],
      [
        { type: "delta", text: "The real answer." },
        { type: "done", value: { reply: { text: "The real answer." }, source: "model", safety: SAFETY } },
      ],
    );
    const env = stubEnvironment(stream);
    try {
      const done = collect([fakeUserMessage("what's the answer")]);
      await new Promise((resolve) => setTimeout(resolve, 10));
      release();
      const { yields } = await done;
      expect(yields[0]?.content).toEqual([{ type: "reasoning", text: "reasoning about the" }]);
      expect(lastText(yields)).toBeUndefined();
      expect(yields[yields.length - 1]?.content).toEqual([
        { type: "reasoning", text: "reasoning about the" },
        { type: "text", text: "The real answer." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("reasoning is never spoken or shown as text - only the answer is", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "reasoning", text: "reasoning about the answer here" },
        { type: "delta", text: "The real answer." },
        { type: "done", value: { reply: { text: "The real answer." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what's the answer")]);
      for (const y of yields) for (const part of y.content ?? []) if (part.type === "text") expect(part.text).not.toContain("reasoning about");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsCalls).toEqual(["The real answer."]);
    } finally {
      env.restore();
    }
  });

  // The adapter shows released text exactly as sent; it holds nothing back
  // looking for a tag the wire never carries (rule 9: no client-side parsing).
  test("ANSWER-IMG-04: the picture set lands after the text already shown, and the reply keeps that order when done", async () => {
    const pid = `ai_${"1".padStart(32, "0")}`;
    const item = { id: pid, src: `/api/answer-image/${pid}?v=tile`, full: `/api/answer-image/${pid}?v=full`, width: 640, height: 480, alt: "a tower", caption: "a tower", source: { title: "Tower", site: "commons.wikimedia.org", url: "https://commons.wikimedia.org/wiki/File:Tower.jpg" } };
    const gallery = { ...galleryBlockFor({ visible: 1, items: [item] }, "Eiffel Tower", "show_images test", "1:0:testnode")!, after_paragraph: 1 };
    const env = stubEnvironment(
      ndjsonStream([
        { type: "turn_meta", conversation_id: "c1", turn_id: "t1" },
        { type: "delta", text: "The tower is tall.\n\n" },
        { t: "block", call_id: "call-img", block: gallery },
        { type: "delta", text: "It is in Paris." },
        { type: "done", value: { reply: { text: "The tower is tall.\n\nIt is in Paris." }, source: "model", safety: SAFETY, turn_id: "t1", blocks: [gallery] } },
      ]),
    );
    try {
      const { yields, error } = await collect([fakeUserMessage("what does the tower look like")]);
      expect(error).toBeUndefined();
      const shapes = yields.filter((y) => y.content).map((y) => y.content!.map((p) => p.type === "text" ? `text:${p.text}` : p.type === "data" ? `data:${(p as { name: string }).name}` : p.type));
      // Every yield after the set arrives keeps the earlier text first, unmoved.
      expect(shapes).toContainEqual(["text:The tower is tall.", "data:answer_block"]);
      expect(shapes.at(-1)).toEqual(["text:The tower is tall.", "data:answer_block", "text:It is in Paris."]);
      const firstWithData = shapes.findIndex((s) => s.includes("data:answer_block"));
      for (const shape of shapes.slice(firstWithData)) expect(shape[0]).toBe("text:The tower is tall.");
    } finally {
      env.restore();
    }
  });

  test("a released delta is shown as sent, never held back for a possible <think> tag", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Use the <thi" },
        { type: "done", value: { reply: { text: "Use the <thi" }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("how")]);
      const first = yields.find((y) => y.content?.some((part) => part.type === "text"));
      expect(first?.content).toEqual([{ type: "text", text: "Use the <thi" }]);
    } finally {
      env.restore();
    }
  });

  test("sentences split across deltas are spoken whole, and a trailing fragment is flushed at done", async () => {
    const fullText = "First. Second sentence here. Third part no period";
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "First. Second sen" },
        { type: "delta", text: "tence here. Third part no period" },
        { type: "done", value: { reply: { text: fullText }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what's the answer")]);
      expect(lastText(yields)).toBe(fullText);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsCalls).toEqual(["First.", "Second sentence here.", "Third part no period"]);
    } finally {
      env.restore();
    }
  });

  // Jesse, 2026-09-06: the composer's own Send/Stop toggle tracks only
  // text generation, so it flipped back to "Send" while a reply was still
  // being spoken - onSpeakingChange (ChatPage.tsx's "stop speaking"
  // control) exists specifically because these two are genuinely
  // different signals, not the same thing twice.
  test("onSpeakingChange tracks the reply's own audio, independent of when text generation finishes", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Hello there." },
        { type: "done", value: { reply: { text: "Hello there." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const speakingEvents: boolean[] = [];
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        onSpeakingChange: (speaking) => speakingEvents.push(speaking),
      });
      const options = {
        messages: [fakeUserMessage("hi")],
        runConfig: {},
        abortSignal: new AbortController().signal,
        context: {},
        unstable_getMessage: () => fakeUserMessage("hi"),
      } as unknown as ChatModelRunOptions;
      // Draining the generator to completion is exactly "text generation
      // finished" - speech (a separate TTS fetch, then playback) hasn't
      // necessarily caught up yet, which is the entire gap this exists to
      // cover. eslint's no-unused-vars only ignores a leading-underscore
      // NAME on function args (argsIgnorePattern), not a for-of binding,
      // hence the inline disable for this one intentionally-discarded value.
      for await (const value of runAdapter(adapter, options)) {
        void value;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(speakingEvents).toEqual([false, true, false]);
    } finally {
      env.restore();
    }
  });
});

// SHELL-02: the reasoning Element (thread.aui.tsx) has an actual mount
// point now (/chat), so the `reasoning` wire event (REASONING-01)
// stops being discarded client-side and becomes its own
// ReasoningMessagePart alongside the reply text.
describe("createChatModelAdapter reasoning (SHELL-02)", () => {
  test("a reasoning event renders as its own part alongside the reply text, not discarded", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "reasoning", text: "Let me think about this." },
        { type: "delta", text: "The answer is 42." },
        { type: "done", value: { reply: { text: "The answer is 42." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what is the answer")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "reasoning", text: "Let me think about this." },
        { type: "text", text: "The answer is 42." },
      ]);
    } finally {
      env.restore();
    }
  });

  // REASONING-02: a tool-calling reply never streams a live `reasoning`
  // event (its reasoning never rides a visible span to split out of) -
  // `event.value.reasoning` (wire.ts's own buffered fallback) is what
  // the reasoning Element renders for exactly that case.
  test("a tool-calling reply with no live reasoning event falls back to the done event's own reasoning field", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "It's sunny today." },
        { type: "done", value: { reply: { text: "It's sunny today." }, reasoning: "Checking the weather tool.", source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what's the weather")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "reasoning", text: "Checking the weather tool." },
        { type: "text", text: "It's sunny today." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("speakReplies: false never calls TTS, even though the reply still renders and streams", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "First sentence." },
        { type: "done", value: { reply: { text: "First sentence." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        speakReplies: false,
      });
      const options = {
        messages: [fakeUserMessage("hi there")],
        runConfig: {},
        abortSignal: new AbortController().signal,
        context: {},
        unstable_getMessage: () => fakeUserMessage("hi there"),
      } as unknown as ChatModelRunOptions;
      const yields: ChatModelRunResult[] = [];
      for await (const r of runAdapter(adapter, options)) yields.push(r);
      expect(lastText(yields)).toBe("First sentence.");
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsCalls).toEqual([]);
    } finally {
      env.restore();
    }
  });

  // VOICE-LIVE-02: consumeSpoken() is the one place `spoken: true` ever
  // reaches the wire - RESP-01's own flag, read once per send and reset,
  // the same single-shot shape consumeTemporary()/consumePackageScope()
  // already establish.
  test("consumeSpoken() arms spoken: true on the request, once, then resets", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Hi!" },
        { type: "done", value: { reply: { text: "Hi!" }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      let spoken = true;
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        consumeSpoken: () => {
          const value = spoken || undefined;
          spoken = false;
          return value;
        },
      });
      const options = { messages: [fakeUserMessage("hi")], runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => fakeUserMessage("hi") } as unknown as ChatModelRunOptions;
      const yields: ChatModelRunResult[] = [];
      for await (const r of runAdapter(adapter, options)) yields.push(r);
      expect(env.turnBodies[0]).toMatchObject({ spoken: true });
    } finally {
      env.restore();
    }
  });

  // VOICE-LIVE-02: `speakReplies` also accepts a getter, read fresh
  // every send - the live voice session flips it on only while it's
  // open; a typed message sent while it's closed never speaks.
  test("speakReplies as a function is read per send, not fixed at adapter creation", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "First sentence." },
        { type: "done", value: { reply: { text: "First sentence." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      let liveOpen = false;
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        speakReplies: () => liveOpen,
      });
      const options = { messages: [fakeUserMessage("hi")], runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => fakeUserMessage("hi") } as unknown as ChatModelRunOptions;
      const yields: ChatModelRunResult[] = [];
      for await (const r of runAdapter(adapter, options)) yields.push(r);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(env.ttsCalls).toEqual([]);

      liveOpen = true;
      const env2 = stubEnvironment(
        ndjsonStream([
          { type: "delta", text: "Second sentence." },
          { type: "done", value: { reply: { text: "Second sentence." }, source: "model", safety: SAFETY } },
        ]),
      );
      try {
        const yields2: ChatModelRunResult[] = [];
        for await (const r of runAdapter(adapter, { ...options, messages: [fakeUserMessage("hi again")] } as ChatModelRunOptions)) yields2.push(r);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(env2.ttsCalls.length).toBeGreaterThan(0);
      } finally {
        env2.restore();
      }
    } finally {
      env.restore();
    }
  });
});

// SHELL-02 slice 3: weather's and almanac-date's own structured result
// (wire.ts's `structured_part`) becomes a real ToolCallMessagePart, not
// Home-drawn prose - `toolName` is the producing package's own real
// id (`structured_part.tool_id`), so ChatPage.tsx's registered
// spec-sheet render (and, for anything else, Thread's own built-in
// ToolFallback) both key on something honest.
describe("createChatModelAdapter structured results (SHELL-02 slice 3)", () => {
  test("a structured_part on the done event becomes a real tool-call part, named for its producing package, card before prose", async () => {
    const structuredPart = { kind: "spec_sheet" as const, tool_id: "weather", title: "Lantern Bay", rows: [{ label: "Temperature", value: "61°F" }] };
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "It's 61°F in Lantern Bay." },
        { type: "done", value: { turn_id: "turn-weather123", reply: { text: "It's 61°F in Lantern Bay." }, source: "plugin", safety: SAFETY, structured_part: structuredPart } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what's the weather")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "tool-call", toolCallId: "turn-weather123-structured", toolName: "weather", args: {}, argsText: "", result: structuredPart },
        { type: "text", text: "It's 61°F in Lantern Bay." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a plain-text reply with no structured_part yields no tool-call part", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Basil and parsley are easy herbs." },
        { type: "done", value: { turn_id: "turn-herbs123", reply: { text: "Basil and parsley are easy herbs." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what herbs should I grow")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([{ type: "text", text: "Basil and parsley are easy herbs." }]);
    } finally {
      env.restore();
    }
  });
});

// APPROVE-CARD-01: `TurnValue.confirm` (wire.ts) - set only on the turn
// that just parked a confirm_needed/consent_needed ask (turnNext.ts's
// finishTurn() "asked" branch) - becomes a real ToolCallMessagePart the
// same way structured_part/artifact above do, `toolName: "confirm"`
// (ConfirmTool's own registration, ChatPage.tsx), card before the
// prose that carries the actual question text.
describe("createChatModelAdapter confirm results (APPROVE-CARD-01)", () => {
  test("confirm on the done event becomes a real tool-call part, under the prose that asks (APPROVE-CALM-01)", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Go ahead and lock the doors?" },
        { type: "done", value: { turn_id: "turn-confirm123", reply: { text: "Go ahead and lock the doors?" }, source: "confirm", safety: SAFETY, confirm: { package_id: "lock-doors", open: true } } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("lock the doors")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "text", text: "Go ahead and lock the doors?" },
        { type: "tool-call", toolCallId: "turn-confirm123-confirm", toolName: "confirm", args: {}, argsText: "", result: { package_id: "lock-doors", open: true, turn_id: "turn-confirm123" } },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a plain-text reply with no confirm yields no confirm tool-call part", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Basil and parsley are easy herbs." },
        { type: "done", value: { turn_id: "turn-herbs789", reply: { text: "Basil and parsley are easy herbs." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what herbs should I grow")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([{ type: "text", text: "Basil and parsley are easy herbs." }]);
    } finally {
      env.restore();
    }
  });

  // The same single-shot shape consumeSpoken()/consumeTemporary()/
  // consumePackageScope() already establish - consumeAskAnswer() is the
  // one place `ask_answer` ever reaches the wire (ConfirmTool's own
  // respondToApproval handler, ChatPage.tsx).
  test("consumeAskAnswer() arms ask_answer on the request, once, then resets", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Sure, locking the doors." },
        { type: "done", value: { reply: { text: "Sure, locking the doors." }, source: "plugin", plugin_id: "lock-doors", safety: SAFETY } },
      ]),
    );
    try {
      let askAnswer: { turnId: string; approved: boolean; edit?: Record<string, string | number> } | undefined = { turnId: "turn-confirm123", approved: true, edit: { note: "updated" } };
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => undefined,
        turnSchedulerRef: { current: null },
        consumeAskAnswer: () => {
          const value = askAnswer;
          askAnswer = undefined;
          return value;
        },
      });
      const options = { messages: [fakeUserMessage("Yes")], runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => fakeUserMessage("Yes") } as unknown as ChatModelRunOptions;
      const yields: ChatModelRunResult[] = [];
      for await (const r of runAdapter(adapter, options)) yields.push(r);
      expect(env.turnBodies[0]).toMatchObject({ ask_answer: { turn_id: "turn-confirm123", approved: true, edit: { note: "updated" } } });
    } finally {
      env.restore();
    }
  });
});

// FORM-CHAT-WEB-01: `TurnValue.ask` (typed package ask) becomes a tool-call part named "ask";
// Submit goes out as `ask_answer { turn_id, values }`; a refused Submit reaches the form, not the chat.
describe("createChatModelAdapter typed asks (FORM-CHAT-WEB-01)", () => {
  const ASK = {
    turn_id: "turn-ask1",
    prompt: "What time should I remind you?",
    fields: [{ name: "when", label: "When", kind: "date_time", required: true }, { name: "note", label: "Note", kind: "text", required: false, max_length: 500 }],
    expires_at: "2099-01-01T00:00:00.000Z",
  };
  const done = (extra: Record<string, unknown>) => ndjsonStream([
    { type: "delta", text: "What time should I remind you?" },
    { type: "done", value: { turn_id: "turn-ask1", reply: { text: "What time should I remind you?" }, source: "plugin", safety: SAFETY, ...extra } },
  ]);

  test("a valid ask becomes an ask tool-call part under the prose", async () => {
    const env = stubEnvironment(done({ ask: ASK }));
    try {
      const { yields } = await collect([fakeUserMessage("remind me to call the dentist")]);
      expect(yields[yields.length - 1]?.content).toEqual([
        { type: "text", text: "What time should I remind you?" },
        { type: "tool-call", toolCallId: "turn-ask1-ask", toolName: "ask", args: {}, argsText: "", result: ASK },
      ]);
    } finally {
      env.restore();
    }
  });

  test.each([
    ["an unknown field kind", { ...ASK, fields: [{ name: "x", label: "X", kind: "file", required: true }] }],
    ["no fields", { ...ASK, fields: [] }],
    ["a choice without options", { ...ASK, fields: [{ name: "x", label: "X", kind: "choice", required: true }] }],
    ["a non-object", "nonsense"],
    ["a missing prompt", { ...ASK, prompt: undefined }],
  ])("%s keeps the text fallback and draws no form", async (_name, ask) => {
    const env = stubEnvironment(done({ ask }));
    try {
      const { yields, error } = await collect([fakeUserMessage("remind me")]);
      expect(error).toBeUndefined();
      expect(yields[yields.length - 1]?.content).toEqual([{ type: "text", text: "What time should I remind you?" }]);
    } finally {
      env.restore();
    }
  });

  test("a form answer sends ask_answer { turn_id, values } and reports the send as accepted", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "Done." }, { type: "done", value: { turn_id: "turn-ask2", reply: { text: "Done." }, source: "plugin", safety: SAFETY } }]));
    const settled: unknown[] = [];
    try {
      const { error } = await collect([fakeUserMessage("I filled in the form.")], undefined, undefined, undefined, undefined, undefined, {
        consumeAskAnswer: () => ({ turnId: "turn-ask1", values: { when: "2030-01-01T09:00", note: "bring the card" }, onSettled: (o) => settled.push(o) }),
      });
      expect(error).toBeUndefined();
      expect(env.turnBodies[0]).toMatchObject({ text: "I filled in the form.", ask_answer: { turn_id: "turn-ask1", values: { when: "2030-01-01T09:00", note: "bring the card" } } });
      expect(env.turnBodies[0]).not.toHaveProperty("ask_answer.approved");
      expect(settled).toEqual([{ ok: true }]);
    } finally {
      env.restore();
    }
  });

  test("a stale confirmation is reported through the calm reply channel", async () => {
    const original = globalThis.fetch;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    const replyStates: string[] = [];
    const replyTexts: string[] = [];
    try {
      const { error } = await collect([fakeUserMessage("Yes")], undefined, undefined, undefined, undefined, undefined, {
        openStream: () => Promise.reject(new ApiError("stale", 409, "ask_stale", undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, "answered")),
        consumeAskAnswer: () => ({ turnId: "turn-ask1", approved: true }),
        onReplyState: (state) => replyStates.push(state),
        onReplyText: (text) => replyTexts.push(text),
      });
      expect(error).toBeUndefined();
      expect(replyTexts).toEqual(["That was already answered on another device."]);
      expect(replyStates).toContain("ready");
      expect(replyStates).not.toContain("error");
    } finally {
      globalThis.fetch = original;
    }
  });

  test.each([
    [409, "ask_stale", "This form was already submitted or has expired. Ask again to get a new form.", "This form has expired or was already sent. Ask me again to get a new form."],
    [400, "invalid_input", 'A value is needed for "When". Correct that field and submit the form again.', 'The answer for "When" did not fit. Correct that field, then submit the form again.'],
  ])("a %s %s refusal goes to the form with failureCopy wording and ends the send quietly", async (status, code, hubError, expected) => {
    const original = globalThis.fetch;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ error: hubError, code }, { status }))) as unknown as typeof fetch;
    const settled: Array<{ ok: boolean; code?: string; message?: string }> = [];
    try {
      const { error, yields } = await collect([fakeUserMessage("I filled in the form.")], undefined, undefined, undefined, undefined, undefined, {
        consumeAskAnswer: () => ({ turnId: "turn-ask1", values: { when: "" }, onSettled: (o) => settled.push(o) }),
      });
      expect(settled).toEqual([{ ok: false, code, message: expected }]);
      expect((error as Error | undefined)?.name).toBe("AbortError");
      expect(yields.every((y) => !JSON.stringify(y).includes("error"))).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });

  test("submitted values and the prompt never reach the console or localStorage", async () => {
    const SENTINEL = "sentinel-4417-dentist";
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "Done." }, { type: "done", value: { turn_id: "turn-ask3", reply: { text: "Done." }, source: "plugin", safety: SAFETY } }]));
    const seen: string[] = [];
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const saved = methods.map((m) => console[m]);
    for (const m of methods) console[m] = (...args: unknown[]) => { seen.push(JSON.stringify(args)); };
    const stored = new Map<string, string>();
    const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k), clear: () => stored.clear() } });
    try {
      await collect([fakeUserMessage("I filled in the form.")], undefined, undefined, undefined, undefined, undefined, {
        consumeAskAnswer: () => ({ turnId: "turn-ask1", values: { note: SENTINEL } }),
      });
      expect(seen.join("")).not.toContain(SENTINEL);
      expect([...stored.values()].join("")).not.toContain(SENTINEL);
    } finally {
      methods.forEach((m, i) => { console[m] = saved[i]!; });
      if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
      env.restore();
    }
  });
});

// PROJECT-PROGRESS-01: `start_project`'s own outcome names the project id
// it just launched (wire.ts's `TurnValue.project`) - a real
// ToolCallMessagePart here, `toolName: "project"` (ChatPage.tsx's
// registered JobProgress render polls GET /api/projects/:id for the rest).
// AFTER the text, not before, since 2026-09-27 (Jesse found live): a
// project's card is a "here's what came of that" footer like sources, the
// same reasoning chatHistoryAdapter.ts's own #182 reload-path rule
// already applies to a project's finished artifact - putting it before
// text here, while live, meant ProjectResultReload's later
// `reloadMainThread()` visibly relocated the same card once the reload
// landed.
describe("createChatModelAdapter project progress (PROJECT-PROGRESS-01)", () => {
  test("a project on the done event becomes a real tool-call part, card after prose", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Starting a bedtime story now - 2 steps, about 1 minute." },
        {
          type: "done",
          value: {
            turn_id: "turn-project123",
            reply: { text: "Starting a bedtime story now - 2 steps, about 1 minute." },
            source: "model",
            safety: SAFETY,
            project: { id: "proj-example123" },
          },
        },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("write me a bedtime story")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "text", text: "Starting a bedtime story now - 2 steps, about 1 minute." },
        { type: "tool-call", toolCallId: "turn-project123-project", toolName: "project", args: {}, argsText: "", result: { id: "proj-example123" } },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a plain reply with no project yields no project tool-call part", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Basil and parsley are easy herbs." },
        { type: "done", value: { turn_id: "turn-herbs789", reply: { text: "Basil and parsley are easy herbs." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what herbs should I grow")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([{ type: "text", text: "Basil and parsley are easy herbs." }]);
    } finally {
      env.restore();
    }
  });
});

// Jesse, live-found 2026-09-27: "auto open the canvas... this should
// be the default when generating an artifact that requires the
// canvas" - `onArtifactReady` fires exactly once, right where `artifact`
// (chatModelAdapter.ts) is known non-null on the turn's own terminal
// event, so ChatPage.tsx can open the canvas with no click needed.
describe("createChatModelAdapter onArtifactReady", () => {
  test("a write_document reply calls onArtifactReady with the new artifact's id", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Wrote it." },
        {
          type: "done",
          value: {
            turn_id: "turn-artifact123",
            reply: { text: "Wrote it." },
            source: "plugin",
            plugin_id: "write_document",
            safety: SAFETY,
            artifact: { id: "art-example123", version: 1 },
          },
        },
      ]),
    );
    const ready: string[] = [];
    try {
      await collect([fakeUserMessage("write me a short note")], undefined, undefined, undefined, (id) => ready.push(id));
      expect(ready).toEqual(["art-example123"]);
    } finally {
      env.restore();
    }
  });

  test("a plain reply with no artifact never calls onArtifactReady", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Basil and parsley are easy herbs." },
        { type: "done", value: { turn_id: "turn-herbs789", reply: { text: "Basil and parsley are easy herbs." }, source: "model", safety: SAFETY } },
      ]),
    );
    const ready: string[] = [];
    try {
      await collect([fakeUserMessage("what herbs should I grow")], undefined, undefined, undefined, (id) => ready.push(id));
      expect(ready).toEqual([]);
    } finally {
      env.restore();
    }
  });
});

// Native source parts preserve the search result order used by numbered citations.
describe("createChatModelAdapter sources", () => {
  const SOURCE = { id: "src-abc123", kind: "web" as const, title: "Lantern Bay tide chart", url: "https://example.com/tides", site: "example.com", snippet: null, source: "turn-tide123", created_at: "2026-09-22T00:00:00.000Z", hlc: "1788000000000:0:test" };

  test("sources on the done event become native source parts after the text part", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "High tide is at 4pm." },
        { type: "done", value: { turn_id: "turn-tide123", reply: { text: "High tide is at 4pm." }, source: "model", safety: SAFETY, sources: [SOURCE] } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("when's high tide")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([{ type: "text", text: "High tide is at 4pm." }, { type: "source", sourceType: "url", id: SOURCE.id, url: SOURCE.url, title: SOURCE.title }]);
    } finally {
      env.restore();
    }
  });

  test("a reply with no sources yields no source parts", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Basil and parsley are easy herbs." },
        { type: "done", value: { turn_id: "turn-herbs456", reply: { text: "Basil and parsley are easy herbs." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what herbs should I grow")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([{ type: "text", text: "Basil and parsley are easy herbs." }]);
    } finally {
      env.restore();
    }
  });

  test("a structured_part and sources on the same reply: structured card first, text, then native sources", async () => {
    const structuredPart = { kind: "spec_sheet" as const, tool_id: "weather", title: "Lantern Bay", rows: [{ label: "Temperature", value: "61°F" }] };
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "It's 61°F in Lantern Bay." },
        { type: "done", value: { turn_id: "turn-weather789", reply: { text: "It's 61°F in Lantern Bay." }, source: "plugin", safety: SAFETY, structured_part: structuredPart, sources: [SOURCE] } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what's the weather")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "tool-call", toolCallId: "turn-weather789-structured", toolName: "weather", args: {}, argsText: "", result: structuredPart },
        { type: "text", text: "It's 61°F in Lantern Bay." },
        { type: "source", sourceType: "url", id: SOURCE.id, url: SOURCE.url, title: SOURCE.title },
      ]);
    } finally {
      env.restore();
    }
  });
});

// TOOL-EVENTS-01 (spec-v0.1.16): tool_call/tool_result/tool_error aren't
// emitted by any real package yet (the backend half - docs/dev.md's own
// handoff note - hasn't landed), so these are scripted the same way
// slice 5(a)'s sources tests were before CHAT-16 landed emission:
// consumer before producer, proven against the wire shape spec-v0.1.16
// promises, not a real turn. Events use `t`, not `type` - a separate
// discriminant from the rest of this stream (chatModelAdapter.ts's own
// comment on why).
describe("createChatModelAdapter tool timeline (TOOL-EVENTS-01, frontend half)", () => {
  test("the song card streams before done and stays single when done names the same job", async () => {
    const stream = staggeredNdjsonStream([
      { type: "turn_meta", turn_id: "turn-song", conversation_id: "conv-song", resume_token: "resume-song" },
      { type: "delta", text: "Making your song." },
      { t: "tool_call", call_id: "call-song", package_id: "generate_music", args: {} },
      { t: "tool_result", call_id: "call-song", package_id: "generate_music", outcome: { text: "Queued", musicJobId: "mus-1" } },
    ], [
      { type: "done", value: { turn_id: "turn-song", reply: { text: "Making your song." }, music: { id: "mus-1" }, source: "model", safety: SAFETY } },
    ]);
    const env = stubEnvironment(stream.stream);
    try {
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null } });
      const messages = [fakeUserMessage("Make a song")];
      const options = { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0]! } as unknown as ChatModelRunOptions;
      const run = runAdapter(adapter, options);
      const song = { type: "tool-call" as const, toolCallId: "turn-song-song", toolName: "song", args: {}, argsText: "", result: { id: "mus-1" } };
      // Read through the tool result while done is still withheld.
      let streamed;
      for (;;) {
        const next = await run.next();
        expect(next.done).toBe(false);
        const timeline = next.value?.content?.find((part) => part.type === "tool-call" && part.toolName === "tool_timeline");
        if (timeline?.type === "tool-call" && JSON.stringify(timeline.result).includes('"state":"ok"')) {
          streamed = next.value?.content;
          break;
        }
      }
      expect(streamed?.at(-1)).toEqual(song);
      expect(streamed?.findIndex((part) => part.type === "text")).toBeLessThan(streamed!.length - 1);
      stream.release();
      let final;
      for await (const result of run) if (result.content) final = result.content;
      expect(final?.filter((part) => part.type === "tool-call" && part.toolName === "song")).toEqual([song]);
    } finally { stream.release(); env.restore(); }
  });

  test("a tool_call followed by a tool_result becomes a tool_timeline part, before the text part", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: { query: "tide chart" }, call_id: "call-1" },
        { t: "tool_result", call_id: "call-1", package_id: "websearch", outcome: { text: "3 results" } },
        { type: "delta", text: "High tide is at 4pm." },
        { type: "done", value: { turn_id: "turn-tide999", reply: { text: "High tide is at 4pm." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("when's high tide")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "tool-call", toolCallId: "turn-tide999-tools", toolName: "tool_timeline", args: {}, argsText: "", result: [{ callId: "call-1", packageId: "websearch", state: "ok" }] },
        { type: "text", text: "High tide is at 4pm." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a tool_result's sites ride along on the tool_timeline part's call (TOOL-EVENTS-02)", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: { query: "mariners score" }, call_id: "call-1" },
        { t: "tool_result", call_id: "call-1", package_id: "websearch", outcome: { text: "4-2", sites: [{ host: "mlb.com", url: "https://www.mlb.com/mariners" }] } },
        { type: "delta", text: "The Mariners won 4-2." },
        { type: "done", value: { turn_id: "turn-tools999", reply: { text: "The Mariners won 4-2." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("who won the mariners game")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        {
          type: "tool-call",
          toolCallId: "turn-tools999-tools",
          toolName: "tool_timeline",
          args: {},
          argsText: "",
          result: [{ callId: "call-1", packageId: "websearch", state: "ok", sites: [{ host: "mlb.com", url: "https://www.mlb.com/mariners" }] }],
        },
        { type: "text", text: "The Mariners won 4-2." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a tool_call with no matching result yet stays in the running state", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: {}, call_id: "call-1" },
        { type: "done", value: { turn_id: "turn-run1", reply: { text: "Still working." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("search")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "tool-call", toolCallId: "turn-run1-tools", toolName: "tool_timeline", args: {}, argsText: "", result: [{ callId: "call-1", packageId: "websearch", state: "running" }] },
        { type: "text", text: "Still working." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a tool_error event keeps its failure kind on the timeline call", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: {}, call_id: "call-1" },
        { t: "tool_error", call_id: "call-1", package_id: "websearch", error: "timed out" },
        { type: "done", value: { turn_id: "turn-err1", reply: { text: "Something went wrong." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("search")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        { type: "tool-call", toolCallId: "turn-err1-tools", toolName: "tool_timeline", args: {}, argsText: "", result: [{ callId: "call-1", packageId: "websearch", state: "error", failureKind: "timed out" }] },
        { type: "text", text: "Something went wrong." },
      ]);
      expect(last?.metadata?.custom).toMatchObject({ failedTool: true, turnId: "turn-err1" });
    } finally {
      env.restore();
    }
  });

  test("tool_error text is never stored on the timeline call", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: {}, call_id: "call-1" },
        { t: "tool_error", call_id: "call-1", package_id: "websearch", error: "unavailable" },
        { type: "done", value: { turn_id: "turn-err2", reply: { text: "I could not look that up." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("search")]);
      const timeline = yields.at(-1)?.content?.find((part) => part.type === "tool-call");
      expect(timeline).toMatchObject({ result: [{ failureKind: "unavailable" }] });
      expect(JSON.stringify(timeline)).not.toContain("raw");
    } finally {
      env.restore();
    }
  });

  test("two interleaved tool calls keep call order and resolve independently", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: {}, call_id: "call-1" },
        { t: "tool_call", package_id: "weather", args: {}, call_id: "call-2" },
        { t: "tool_result", call_id: "call-2", package_id: "weather", outcome: { text: "61F" } },
        { t: "tool_result", call_id: "call-1", package_id: "websearch", outcome: { text: "3 results" } },
        { type: "done", value: { turn_id: "turn-multi1", reply: { text: "Here's what I found." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("search and check weather")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        {
          type: "tool-call",
          toolCallId: "turn-multi1-tools",
          toolName: "tool_timeline",
          args: {},
          argsText: "",
          result: [
            { callId: "call-1", packageId: "websearch", state: "ok" },
            { callId: "call-2", packageId: "weather", state: "ok" },
          ],
        },
        { type: "text", text: "Here's what I found." },
      ]);
    } finally {
      env.restore();
    }
  });

  // A review caught this: the kit's own ToolTimeline Element used to key
  // each rendered step by `chip` (the package id) - two calls to the
  // SAME package in one turn (two separate searches, e.g.) would collide
  // on an identical React key. Fixed in the kit (key by index, ui-v0.5.28,
  // the same fix elements/sources.tsx already got for its own domain-key
  // collision) - this proves the DATA side doesn't collapse the two
  // calls into one entry, which the render-side key fix depends on.
  test("two calls to the same package keep two distinct entries", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "websearch", args: { query: "tide chart" }, call_id: "call-1" },
        { t: "tool_call", package_id: "websearch", args: { query: "moon phase" }, call_id: "call-2" },
        { t: "tool_result", call_id: "call-1", package_id: "websearch", outcome: { text: "3 results" } },
        { t: "tool_result", call_id: "call-2", package_id: "websearch", outcome: { text: "1 result" } },
        { type: "done", value: { turn_id: "turn-samepkg1", reply: { text: "Here's what I found." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("search twice")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([
        {
          type: "tool-call",
          toolCallId: "turn-samepkg1-tools",
          toolName: "tool_timeline",
          args: {},
          argsText: "",
          result: [
            { callId: "call-1", packageId: "websearch", state: "ok" },
            { callId: "call-2", packageId: "websearch", state: "ok" },
          ],
        },
        { type: "text", text: "Here's what I found." },
      ]);
    } finally {
      env.restore();
    }
  });

  test("a tool_result for a call_id never seen is ignored, not invented as a step", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_result", call_id: "call-orphan", package_id: "websearch", outcome: { text: "3 results" } },
        { type: "delta", text: "Here's what I found." },
        { type: "done", value: { turn_id: "turn-orphan1", reply: { text: "Here's what I found." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("search")]);
      const last = yields[yields.length - 1];
      expect(last?.content).toEqual([{ type: "text", text: "Here's what I found." }]);
    } finally {
      env.restore();
    }
  });
});

// Lane 11 item 1 (docs/plans/session-b-lane-11-2026-09-13.md): CHAT-16's
// forward-compatible `status` event (chatTurnActivity.ts's own header on
// why it's cast this way, not yet a real TurnStreamEvent member) and the
// transient activity line both producer sides drive - the render side
// (thread.aui.tsx's "indicator" case reading chatTurnActivity.ts's
// useTurnActivity()) is the same "read straight off the message's own
// metadata" shape the old source caption and chatMemoryChip.tsx already
// have direct coverage for, so what's new here is only the producer: what the
// adapter yields and when, one test per acceptance promise. No live
// screenshot is possible for this item: the backend doesn't emit a real
// `status` event yet (Session A, CHAT-16) - this file's own stubbed
// stream is the only fixture that exists to test against.
describe("Lane 11 item 1: the transient activity line (chatTurnActivity.ts)", () => {
  test("a status event sets the activity line; the first delta clears it", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "status", text: "Checking that for you", stage: "lookup" },
        { type: "delta", text: "Here's what I found." },
        { type: "done", value: { reply: { text: "Here's what I found." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("what's the weather")]);
      expect(yields[0]).toEqual({ metadata: { custom: { activity: "Checking that for you" } } });
      expect(yields[1]).toEqual({ metadata: { custom: {} } });
      expect(yields[2]).toEqual({ content: [{ type: "text", text: "Here's what I found." }] });
      expect(lastText(yields)).toBe("Here's what I found.");
    } finally {
      env.restore();
    }
  });

  // An immediate plugin/safety reply never emits a "delta" at all
  // (chatModelAdapter.ts's own "done" comment) - the terminal event has
  // to be the fallback that clears a shown activity line, not only a
  // delta, or a quick tool-floor reply would leave "Checking that for
  // you" stuck in the message's metadata forever.
  test("a done event with no delta in between still clears a shown activity line", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "status", text: "One moment", stage: "tool" },
        { type: "done", value: { reply: { text: "Quick answer." }, source: "plugin", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("do a thing")]);
      expect(yields[0]).toEqual({ metadata: { custom: { activity: "One moment" } } });
      const finalYield = yields[yields.length - 1];
      expect(finalYield?.metadata?.custom).not.toHaveProperty("activity");
      expect(lastText(yields)).toBe("Quick answer.");
    } finally {
      env.restore();
    }
  });

  test("a stream with no status or spoken_cue never touches the activity line", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "Plain reply." },
        { type: "done", value: { reply: { text: "Plain reply." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("hi")]);
      expect(yields.some((y) => y.metadata?.custom && "activity" in y.metadata.custom)).toBe(false);
      expect(lastText(yields)).toBe("Plain reply.");
    } finally {
      env.restore();
    }
  });
});

describe("createChatModelAdapter errors", () => {
  test("a chat engine failure mid-reply finishes the scheduler so live voice can return to listening", async () => {
    const originalAudioContext = (globalThis as unknown as { AudioContext: unknown }).AudioContext;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "conv-voice-error", turn_id: "turn-voice-error", resume_token: "voice-error-resume" },
      { type: "delta", text: "Partial reply" },
      { type: "error", error: "chat model unavailable: engine stopped", code: "engine_unavailable" },
    ]));
    const speakingEvents: boolean[] = [];
    const schedulerRef: { current: import("@/lib/sentenceSpeechScheduler").SentenceSpeechScheduler | null } = { current: null };
    try {
      const { error } = await collect([fakeUserMessage("spoken question")], undefined, undefined, undefined, undefined, undefined, {
        turnSchedulerRef: schedulerRef,
        onSpeakingChange: (speaking) => speakingEvents.push(speaking),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(error).toBeInstanceOf(ChatTurnError);
      expect(schedulerRef.current).not.toBeNull();
      expect(speakingEvents.filter((speaking) => !speaking).length).toBeGreaterThanOrEqual(2);
      expect(env.turnBodies[0]).toMatchObject({ text: "spoken question" });
    } finally {
      env.restore();
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = originalAudioContext;
    }
  });

  test("a 503 while the AI is still downloading shows the hub's plain sentence and keeps its code", async () => {
    const env = stubEnvironment(() => Promise.resolve(new Response(JSON.stringify({ error: "The AI is still downloading. It will work as soon as the download finishes.", code: "ai_installing" }), { status: 503, headers: { "content-type": "application/json" } })) as Promise<never>);
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(ChatTurnError);
      expect((error as Error).message).toBe("The AI is still downloading. It will work as soon as the download finishes.");
      expect(error).toMatchObject({ code: "ai_installing" });
    } finally {
      env.restore();
    }
  });

  test("a mid-stream error event surfaces the friendly down-state message", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "delta", text: "Partial reply" }, { type: "error", error: "chat model unavailable: llama-server crashed" }]),
    );
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(failureLine("unreachable", false));
      expect((error as Error).message).not.toContain("llama-server");
      expect(error).toMatchObject({ code: "unavailable" });
    } finally {
      env.restore();
    }
  });

  test("a streamed error event becomes a ChatTurnError with its code and the turn id", async () => {
    const message = failureLine("unreachable", false);
    const env = stubEnvironment(
      ndjsonStream([
        { type: "turn_meta", conversation_id: "conv-resume123", turn_id: "turn-resume123", resume_token: "resume-token-test" },
        { type: "error", error: message, code: "engine_unavailable" },
      ]),
    );
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(ChatTurnError);
      expect(error).toMatchObject({ message, code: "engine_unavailable", turnId: "turn-resume123" });
    } finally {
      env.restore();
    }
  });

  // A code review (2026-09-04) found that a stream ending without ever
  // sending a "done" or "error" event (an abnormal connection drop) left
  // the read loop exiting silently - no exception, no failure surfaced.
  test("a stream that ends without a done or error event still surfaces a real failure", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "Partial reply" }]));
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(failureLine("unreachable", false));
    } finally {
      env.restore();
    }
  });

  test("an interrupted stream reconnects from its sequence without duplicating acknowledged text", async () => {
    const value = { reply: { text: "Hello world." }, source: "model", safety: SAFETY, turn_id: "turn-resume123", conversation_id: "conv-resume123" };
    const env = stubEnvironment(
      ndjsonStream([
        { type: "turn_meta", conversation_id: "conv-resume123", turn_id: "turn-resume123", resume_token: "resume-token-test" },
        { type: "delta", text: "Hello", sequence: 1 },
      ]),
      [
        ndjsonStream([
          { type: "turn_meta", conversation_id: "conv-resume123", turn_id: "turn-resume123", resume_token: "resume-token-test" },
          { type: "delta", text: "Hello", sequence: 1 },
          { type: "delta", text: " world.", sequence: 2 },
          { type: "done", value },
        ]),
      ],
    );
    try {
      const result = await collect([fakeUserMessage("hi")]);
      expect(result.error).toBeUndefined();
      expect(lastText(result.yields)).toBe("Hello world.");
      expect(env.turnBodies).toHaveLength(2);
      expect(env.turnBodies[1]).toMatchObject({
        conversation_id: "conv-resume123",
        turn_id: "turn-resume123",
        resume_token: "resume-token-test",
        resume_from: 1,
      });
    } finally {
      env.restore();
    }
  });

  test("a dropped stream with a resume token reports reconnecting then resumed then online", async () => {
    const connection: { phase: string; attempt?: number; resumedTokens?: number }[] = [];
    const value = { reply: { text: "Hello world." }, source: "model", safety: SAFETY, turn_id: "turn-resume123", conversation_id: "conv-resume123" };
    const env = stubEnvironment(
      ndjsonStream([{ type: "turn_meta", conversation_id: "conv-resume123", turn_id: "turn-resume123", resume_token: "resume-token-test" }, { type: "delta", text: "Hello", sequence: 1 }]),
      [ndjsonStream([{ type: "turn_meta", conversation_id: "conv-resume123", turn_id: "turn-resume123", resume_token: "resume-token-test" }, { type: "delta", text: " world.", sequence: 2 }, { type: "done", value }])],
    );
    try {
      const result = await collect([fakeUserMessage("hi")], undefined, () => {}, undefined, undefined, (state) => connection.push(state));
      expect(result.error).toBeUndefined();
      expect(connection).toEqual([{ phase: "online" }, { phase: "reconnecting", attempt: 1 }, { phase: "resumed", resumedTokens: 1 }, { phase: "online" }]);
    } finally { env.restore(); }
  });

  test("a stream that cannot resume reports dropped before the error", async () => {
    const connection: string[] = [];
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "Partial" }]));
    try {
      const result = await collect([fakeUserMessage("hi")], undefined, () => {}, undefined, undefined, (state) => connection.push(state.phase));
      expect(result.error).toBeInstanceOf(Error);
      expect(connection).toEqual(["online", "dropped"]);
    } finally { env.restore(); }
  });

  // CHAT-RESUME-01: what the person sees when the hub restarts in the middle of a reply. A killed hub breaks the open body with a
  // network error; the buffered reply lived only in the hub's memory, so after the restart the resume is refused (503
  // turn_resume_unavailable). Before this row the person got the generic "unreachable" line and a dead reconnect.
  describe("CHAT-RESUME-01: the hub restarts during a reply", () => {
    const META = { type: "turn_meta", conversation_id: "conv-resume123", turn_id: "turn-resume123", resume_token: "resume-token-test" };
    const value = { reply: { text: "Hello world." }, source: "model", safety: SAFETY, turn_id: "turn-resume123", conversation_id: "conv-resume123" };
    type Step = "hub_down" | "session_gone" | ReadableStream<Uint8Array>;
    /** First request: the reply starts and the connection then breaks. Later requests follow `steps`; /api/health answers once the hub is "back". */
    function restartEnvironment(steps: Step[]) {
      const env = stubEnvironment(ndjsonStream([META, { type: "delta", text: "Hello", sequence: 1 }]));
      const stubbed = globalThis.fetch;
      const broken = (): ReadableStream<Uint8Array> => {
        const source = ndjsonStream([META, { type: "delta", text: "Hello", sequence: 1 }]).getReader();
        return new ReadableStream<Uint8Array>({ async start(controller) { for (;;) { const { done, value: chunk } = await source.read(); if (done) break; controller.enqueue(chunk); } controller.error(new TypeError("network error")); } });
      };
      let streamCalls = 0;
      const requests: unknown[] = [];
      globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/health")) return Promise.resolve(new Response("{}", { status: 200 }));
        if (!url.includes("/api/turn/stream")) return stubbed(input, init);
        requests.push(JSON.parse(String(init?.body ?? "{}")));
        const call = streamCalls++;
        if (call === 0) return Promise.resolve(new Response(broken(), { status: 200, headers: ASSISTANT_STREAM_HEADERS }));
        const step = steps[call - 1];
        if (step === "hub_down") return Promise.reject(new TypeError("Failed to fetch"));
        if (step === "session_gone") return Promise.resolve(new Response(JSON.stringify({ error: "The turn stream is no longer available.", code: "turn_resume_unavailable" }), { status: 503, headers: { "content-type": "application/json" } }));
        return Promise.resolve(new Response(step!, { status: 200, headers: ASSISTANT_STREAM_HEADERS }));
      }) as unknown as typeof fetch;
      return { requests, restore: env.restore };
    }

    test("a connection broken mid-reply resumes from the sequence it had", async () => {
      const env = restartEnvironment([ndjsonStream([META, { type: "delta", text: " world.", sequence: 2 }, { type: "done", value }])]);
      try {
        const result = await collect([fakeUserMessage("hi")]);
        expect(result.error).toBeUndefined();
        expect(lastText(result.yields)).toBe("Hello world.");
        expect(env.requests[1]).toMatchObject({ resume_token: "resume-token-test", resume_from: 1 });
      } finally { env.restore(); }
    });

    test("while the hub is down the resume waits for it, then picks the reply up", async () => {
      const connection: string[] = [];
      const env = restartEnvironment(["hub_down", ndjsonStream([META, { type: "delta", text: " world.", sequence: 2 }, { type: "done", value }])]);
      try {
        const result = await collect([fakeUserMessage("hi")], undefined, () => {}, undefined, undefined, (state) => connection.push(state.phase));
        expect(result.error).toBeUndefined();
        expect(lastText(result.yields)).toBe("Hello world.");
        expect(env.requests).toHaveLength(3);
        expect(connection.filter((phase) => phase === "reconnecting").length).toBeGreaterThanOrEqual(2);
      } finally { env.restore(); }
    });

    test("after a restart the hub no longer holds the reply: the person is told it was cut off, plainly", async () => {
      const env = restartEnvironment(["hub_down", "session_gone"]);
      try {
        const { error } = await collect([fakeUserMessage("hi")]);
        expect(error).toBeInstanceOf(ChatTurnError);
        expect(error).toMatchObject({ message: "This reply was cut off. Send your message again.", code: "reply_cut_off", turnId: "turn-resume123" });
        // No generic "unreachable" wording, no retry loop against a reply that is gone.
        expect((error as Error).message).not.toBe(failureLine("unreachable", false));
        expect(env.requests).toHaveLength(3);
      } finally { env.restore(); }
    });

    test("a reply the hub no longer holds (the buffer ended) says the same thing straight away", async () => {
      const env = restartEnvironment(["session_gone"]);
      try {
        const { error } = await collect([fakeUserMessage("hi")]);
        expect(error).toMatchObject({ code: "reply_cut_off" });
        expect(env.requests).toHaveLength(2);
      } finally { env.restore(); }
    });
  });

  test("an unreachable hub becomes a ChatTurnError with code hub_unreachable and the restarting line", async () => {
    const env = stubEnvironment(() => Promise.reject(new TypeError("Failed to fetch")));
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(ChatTurnError);
      expect((error as Error).message).toBe("Home is not answering. It is likely restarting, so try again in about a minute.");
      expect(error).toMatchObject({ code: "hub_unreachable", turnId: undefined });
    } finally {
      env.restore();
    }
  });

  test("a failure that is not the hub being down stays client_unreachable with a plain line", async () => {
    const env = stubEnvironment(() => Promise.reject(new Error("something odd")));
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toMatchObject({ code: "client_unreachable", message: "That did not send. Try again." });
    } finally {
      env.restore();
    }
  });

  // docs/plans/session-b-ui.md step 4: "honours abortSignal for stop" -
  // a user-initiated stop must read as cancelled to
  // @assistant-ui/core's local-thread-runtime-core.ts (which checks
  // `e.name === "AbortError"`), not as a failed reply.
  test("an aborted run throws a real AbortError, not the generic failure message", async () => {
    const controller = new AbortController();
    const env = stubEnvironment(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    try {
      const { error } = await collect([fakeUserMessage("hi")], controller.signal);
      expect(error).toBeInstanceOf(DOMException);
      expect((error as DOMException).name).toBe("AbortError");
    } finally {
      env.restore();
    }
  });

  test("Stop tells the hub to cancel the turn; leaving the thread does not", async () => {
    for (const detach of [false, true]) {
      const controller = new AbortController();
      const cancelled: string[] = [];
      const env = stubEnvironment(new ReadableStream<Uint8Array>({ start: () => undefined }));
      const stubbed = globalThis.fetch;
      globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/cancel")) { cancelled.push(url); return Promise.resolve(new Response(JSON.stringify({ cancelled: true }), { headers: { "content-type": "application/json" } })); }
        if (url.includes("/api/turn/stream")) {
          const body = ndjsonStream([{ type: "turn_meta", turn_id: "turn-stop", resume_token: "r", conversation_id: "c" } as never]);
          const reader = body.getReader();
          const held = new ReadableStream<Uint8Array>({
            async pull(c) { const { value, done } = await reader.read(); if (!done) { c.enqueue(value); return; } setTimeout(() => { controller.abort(Object.assign(new Error("stop"), { name: "AbortError", detach })); c.error(new DOMException("aborted", "AbortError")); }, 20); await new Promise(() => undefined); },
          });
          return Promise.resolve(new Response(held, { headers: ASSISTANT_STREAM_HEADERS }));
        }
        return stubbed(input, init);
      }) as unknown as typeof fetch;
      try {
        await collect([fakeUserMessage("hi")], controller.signal);
        expect(cancelled.map((u) => u.replace(/^.*\/api/, "/api"))).toEqual(detach ? [] : ["/api/turn/turn-stop/cancel"]);
      } finally {
        env.restore();
      }
    }
  });

  test("Stop before the hub has answered still cancels the turn once the answer names it", async () => {
    const controller = new AbortController();
    const cancelled: string[] = [];
    let answer: (r: Response) => void = () => undefined;
    let requestSignal: AbortSignal | undefined;
    const env = stubEnvironment(new ReadableStream<Uint8Array>({ start: () => undefined }));
    const stubbed = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/cancel")) { cancelled.push(url.replace(/^.*\/api/, "/api")); return Promise.resolve(new Response(JSON.stringify({ cancelled: true }), { headers: { "content-type": "application/json" } })); }
      if (url.includes("/api/turn/stream")) {
        requestSignal = init?.signal ?? undefined;
        setTimeout(() => controller.abort(Object.assign(new Error("stop"), { name: "AbortError", detach: false })), 10);
        return new Promise<Response>((resolve) => { answer = resolve; });
      }
      return stubbed(input, init);
    }) as unknown as typeof fetch;
    try {
      const { error } = await collect([fakeUserMessage("hi")], controller.signal);
      expect((error as DOMException).name).toBe("AbortError");
      expect(requestSignal?.aborted).toBe(false);
      answer(new Response("", { headers: { ...ASSISTANT_STREAM_HEADERS, "X-Turn-Id": "turn-early" } }));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(cancelled).toEqual(["/api/turn/turn-early/cancel"]);
      expect(requestSignal?.aborted).toBe(true);
    } finally {
      env.restore();
    }
  });

  // Jesse, 2026-09-06: stopping a reply should behave like every other
  // voice/chat app's barge-in - cut audio immediately, not let whatever's
  // already queued keep playing out. scheduler.stop() (unlike finish())
  // is called right away, so that's the observable signal
  // a user-initiated stop actually took the barge-in path.
  test("an aborted run cuts audio immediately (stop), not letting it finish naturally", async () => {
    const originalStop = SentenceSpeechScheduler.prototype.stop;
    const close = mock(function (this: SentenceSpeechScheduler) { return originalStop.call(this); });
    SentenceSpeechScheduler.prototype.stop = close;
    const controller = new AbortController();
    const env = stubEnvironment(() => {
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    });
    try {
      const { error } = await collect([fakeUserMessage("hi")], controller.signal);
      expect(error).toBeInstanceOf(DOMException);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      SentenceSpeechScheduler.prototype.stop = originalStop;
      env.restore();
    }
  });

  // The flip side: a genuine failure (not a user-initiated stop) still
  // lets whatever's already been enqueued finish naturally - only a real
  // Stop click is barge-in.
  test("a mid-stream failure that isn't a user stop never cuts audio short", async () => {
    const originalStop = SentenceSpeechScheduler.prototype.stop;
    const close = mock(function (this: SentenceSpeechScheduler) { return originalStop.call(this); });
    SentenceSpeechScheduler.prototype.stop = close;
    const env = stubEnvironment(
      ndjsonStream([{ type: "delta", text: "Partial reply" }, { type: "error", error: "chat model unavailable: llama-server crashed" }]),
    );
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(Error);
      expect(close).not.toHaveBeenCalled();
    } finally {
      SentenceSpeechScheduler.prototype.stop = originalStop;
      env.restore();
    }
  });

  // A coded error (e.g., "safety_refused" from the backend) surfaces the
  // backend's own message, not the generic "AI isn't answering" banner.
  test("a safety_refused error surfaces the backend's message, not the generic banner", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "delta", text: "Partial reply" }, { type: "error", error: "That response violated our safety policy", code: "safety_refused" }]),
    );
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("That response violated our safety policy");
      expect((error as Error).message).not.toMatch(/check Household/);
    } finally {
      env.restore();
    }
  });

  // SAFETY-01 (#85): a streamed refusal's crisis resources ride on the
  // error event, the one terminal event it sends, and are shown the
  // same way a done value's are.
  test("the crisis resources reach the reply's error with the safety refusal (SAFETY-NOTICE-01)", async () => {
    const line = "If you're in crisis, the 988 Suicide & Crisis Lifeline is free and available 24/7: call or text 988.";
    const support = { title: "Support is available", text: line, actions: [{ label: "Call 988", href: "tel:988" }] };
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "Partial reply" }, { type: "error", error: "I stopped that reply partway, so try asking it a different way.", code: "safety_refused", crisis_resources: line, crisis_support: support }]));
    try {
      const { error } = await collect([fakeUserMessage("hi")], new AbortController().signal);
      expect(error).toBeInstanceOf(ChatTurnError);
      expect((error as ChatTurnError).code).toBe("safety_refused");
      expect((error as ChatTurnError).message).toBe("I stopped that reply partway, so try asking it a different way.");
      expect((error as ChatTurnError).crisisSupport).toEqual(support);
    } finally {
      env.restore();
    }
  });

  // Issue #163, found by a code review of that fix: turning Incognito on
  // via the header toggle mid-chat (not New Thread) still sends the
  // existing durable conversation id, which the backend now refuses with
  // `code: "temporary_mismatch"` (a plain 400 before any stream event, not
  // a mid-stream one - rawStreamPost's own non-ok branch, api.ts). Without
  // this case the person would see the backend's raw, id-bearing error
  // string instead of something they can act on.
  test("a temporary_mismatch error (Incognito turned on mid-chat) gives an actionable message, not the raw backend string", async () => {
    const env = stubEnvironment(
      (() => Promise.resolve(new Response(JSON.stringify({ error: "conversation conv-existing123 is a durable conversation, not temporary", code: "temporary_mismatch" }), { status: 400 }))) as unknown as () => Promise<never>,
    );
    try {
      const { error } = await collect([fakeUserMessage("hi")]);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe("Incognito can't turn on partway through a chat. Start a new chat to go incognito.");
    } finally {
      env.restore();
    }
  });
});

// getmaipai/home#60: an edited message survives a history reload.
// chatHistoryAdapter.test.ts covers the branch reconstruction itself; this
// covers the two pieces run() is responsible for that make it possible -
// sending the edit's own supersedes and stamping a live reply's real turn
// id, both proven directly rather than through a full ChatPage render
// (that render path hit a genuine happy-dom/Radix hover-and-click
// limitation, the same class of gap ChatPage.test.tsx's own header
// comment already documents for a different component; verified live in
// the running app instead).
describe("getmaipai/home#60: supersedes and live turnId", () => {
  test("consumeSupersedes()'s value is sent as the request body's supersedes field", async () => {
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    let capturedBody: { supersedes?: string } | undefined;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/api/turn/stream")) {
        capturedBody = JSON.parse(String(init?.body ?? "{}"));
        return Promise.resolve(
          new Response(ndjsonStream([{ type: "done", value: { reply: { text: "ok" }, source: "model", safety: SAFETY } }]), {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
          }),
        );
      }
      return Promise.reject(new Error(`unstubbed fetch: ${url}`));
    }) as unknown as typeof fetch;
    try {
      const adapter = createChatModelAdapter({
        consumeThinking: () => false,
        consumeSupersedes: () => "turn-original123",
        turnSchedulerRef: { current: null },
      });
      const options = {
        messages: [fakeUserMessage("edited text")],
        runConfig: {},
        abortSignal: new AbortController().signal,
        context: {},
        unstable_getMessage: () => fakeUserMessage("edited text"),
      } as unknown as ChatModelRunOptions;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of runAdapter(adapter, options)) {
        /* drain */
      }
      expect(capturedBody).toMatchObject({ supersedes: "turn-original123" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("a continuation carries the stable partial answer and its source turn", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "done", value: { reply: { text: "The rest." }, source: "model", safety: SAFETY, turn_id: "turn-next", conversation_id: "conv-next" } }]),
    );
    const adapter = createChatModelAdapter({
      consumeThinking: () => false,
      consumeSupersedes: () => undefined,
      consumeContinuation: () => ({ assistantText: "The answer stopped here.", fromTurnId: "turn-stopped" }),
      turnSchedulerRef: { current: null },
    });
    try {
      const options = { messages: [fakeUserMessage("Tell me about bicycles")], runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => fakeUserMessage("Tell me about bicycles") } as unknown as ChatModelRunOptions;
      for await (const value of runAdapter(adapter, options)) {
        void value;
      }
      expect(env.turnBodies[0]).toMatchObject({ text: "Tell me about bicycles", continuation_text: "The answer stopped here.", continuation_of: "turn-stopped" });
    } finally {
      env.restore();
    }
  });

  test("a length-stopped done event leaves the assistant message incomplete", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "done", value: { reply: { text: "Partial answer" }, source: "model", safety: SAFETY, stats: { stop_reason: "length" } } }]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("hi")]);
      expect(yields.at(-1)?.status).toEqual({ type: "incomplete", reason: "length" });
    } finally {
      env.restore();
    }
  });

  // Fixes the gap chatActionBar.tsx's own comment named: "a message from
  // the CURRENT live session has none yet" - turnId used to be populated
  // only once a reload rebuilt it from the database (chatHistoryAdapter.ts).
  test("the done event stamps the real turn_id onto the reply's own metadata for a live (not-yet-reloaded) turn", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "done", value: { reply: { text: "ok" }, source: "model", safety: SAFETY, turn_id: "turn-live456", conversation_id: "conv-live456" } }]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("hi")]);
      const last = yields[yields.length - 1];
      expect(last?.metadata?.custom?.turnId).toBe("turn-live456");
    } finally {
      env.restore();
    }
  });

  // THIN-3G: a reply that offers a new chat carrying the summary marks its
  // chat for the next New chat; the offer is the reply's own text.
  test("a done event with carry_offer marks the chat the next new chat carries from", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "done", value: { reply: { text: "This chat has grown too long." }, source: "model", safety: SAFETY, turn_id: "turn-carry1", conversation_id: "conv-carry1", carry_offer: true } }]),
    );
    try {
      const { yields } = await collect([fakeUserMessage("a long paste")]);
      expect(lastText(yields)).toBe("This chat has grown too long.");
      expect(takeCarry()).toBe("conv-carry1");
      expect(takeCarry()).toBeNull();
    } finally {
      env.restore();
    }
  });

  test("a completed document notifies the research-mode pane after the line", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "done", value: { reply: { text: "Short answer." }, source: "model", safety: SAFETY, turn_id: "turn-research456", conversation_id: "conv-research456", document_available: true } }]),
    );
    const opened: string[] = [];
    const adapter = createChatModelAdapter({
      consumeThinking: () => false,
      consumeSupersedes: () => undefined,
      onResearchDocument: (turnId) => opened.push(turnId),
      turnSchedulerRef: { current: null },
    });
    try {
      const { yields } = await (async () => {
        const options = { messages: [fakeUserMessage("research this")], runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => fakeUserMessage("research this") } as unknown as ChatModelRunOptions;
        const values: ChatModelRunResult[] = [];
        for await (const value of runAdapter(adapter, options)) values.push(value);
        return { yields: values };
      })();
      expect(lastText(yields)).toBe("Short answer.");
      expect(opened).toEqual(["turn-research456"]);
    } finally {
      env.restore();
    }
  });

  // A code review (2026-09-13) found consumeSupersedes() was called after
  // `await deps.getConversationId?.()` and `abortSignal.throwIfAborted()` -
  // an abort or a getConversationId() failure before that point threw past
  // the read-and-reset, leaving chatEditSupersedes.ts's module-scope ref
  // stuck with a stale edit's turn id for the NEXT, unrelated send to
  // wrongly inherit. Moved ahead of both; this proves it stays drained
  // even when everything after it fails.
  test("consumeSupersedes() is drained even when getConversationId() fails before the request is ever sent", async () => {
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    let consumed = false;
    const adapter = createChatModelAdapter({
      consumeThinking: () => false,
      consumeSupersedes: () => {
        consumed = true;
        return "turn-original123";
      },
      getConversationId: () => Promise.reject(new Error("conversation resolution failed")),
      turnSchedulerRef: { current: null },
    });
    const options = {
      messages: [fakeUserMessage("hi")],
      runConfig: {},
      abortSignal: new AbortController().signal,
      context: {},
      unstable_getMessage: () => fakeUserMessage("hi"),
    } as unknown as ChatModelRunOptions;
    try {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of runAdapter(adapter, options)) {
        /* drain */
      }
    } catch {
      /* the failure itself is expected and irrelevant here */
    }
    expect(consumed).toBe(true);
  });
});

describe("the chat asks for the assistant-stream wire", () => {
  test("every turn request, first send and reconnect alike, sends Accept: application/x-assistant-stream", async () => {
    const env = stubEnvironment(
      ndjsonStream([{ type: "turn_meta", conversation_id: "c1", turn_id: "t1", resume_token: "r1" }, { type: "delta", text: "Hi", sequence: 1 }]),
      [ndjsonStream([{ type: "delta", text: " there", sequence: 2 }, { type: "done", value: { turn_id: "t1", reply: { text: "Hi there" }, safety: SAFETY } }])],
    );
    try {
      const { yields, error } = await collect([fakeUserMessage("hello")]);
      expect(error).toBeUndefined();
      expect(lastText(yields)).toBe("Hi there");
      expect(env.turnAccepts).toEqual(["application/x-assistant-stream", "application/x-assistant-stream"]);
    } finally {
      env.restore();
    }
  });

  test("activeTurnRef exposes the heard length of the running scheduler", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "c1", turn_id: "t-live", resume_token: "r1" },
      { type: "delta", text: "Hi", sequence: 1, generation: 2 },
      { type: "done", value: { turn_id: "t-live", reply: { text: "Hi" }, source: "model", safety: SAFETY } },
    ]));
    const activeTurnRef = { current: null as { turnId: string; heardVisibleEnd: () => number } | null };
    const turnSchedulerRef = { current: null as import("@/lib/sentenceSpeechScheduler").SentenceSpeechScheduler | null };
    try {
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef, activeTurnRef, speakReplies: false });
      const messages = [fakeUserMessage("hello")];
      const iterator = runAdapter(adapter, { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0]! } as unknown as ChatModelRunOptions);
      await iterator.next();
      expect(activeTurnRef.current?.turnId).toBe("t-live");
      expect(typeof activeTurnRef.current?.heardVisibleEnd).toBe("function");
      turnSchedulerRef.current!.heardVisibleEndFine = () => 3;
      expect(activeTurnRef.current?.heardVisibleEnd()).toBe(3);
      while (!(await iterator.next()).done) { /* drain */ }
      expect(activeTurnRef.current).toBeNull();
    } finally {
      env.restore();
    }
  });

  test("a spoken reply's turn stays active after it finishes generating, until its voice ends", async () => {
    const env = stubEnvironment(ndjsonStream([
      { type: "turn_meta", conversation_id: "c1", turn_id: "t-spoken", resume_token: "r1" },
      { type: "delta", text: "Once upon a time.", sequence: 1, generation: 2 },
      { type: "done", value: { turn_id: "t-spoken", reply: { text: "Once upon a time." }, source: "model", safety: SAFETY } },
    ]));
    const activeTurnRef = { current: null as { turnId: string; heardVisibleEnd: () => number } | null };
    const turnSchedulerRef = { current: null as import("@/lib/sentenceSpeechScheduler").SentenceSpeechScheduler | null };
    try {
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef, activeTurnRef, speakReplies: true });
      const messages = [fakeUserMessage("tell me a story")];
      const iterator = runAdapter(adapter, { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0]! } as unknown as ChatModelRunOptions);
      await iterator.next();
      const scheduler = turnSchedulerRef.current!;
      scheduler.enqueueSentence = () => {};
      scheduler.finish = () => {};
      while (!(await iterator.next()).done) { /* drain: generation is over, the voice is still going */ }
      expect(activeTurnRef.current?.turnId).toBe("t-spoken");
      scheduler.onEnded?.();
      expect(activeTurnRef.current).toBeNull();
    } finally {
      env.restore();
    }
  });
});

describe("behaviours the old NDJSON adapter carried, proven on the assistant-stream path", () => {
  async function collectWith(deps: Partial<Parameters<typeof createChatModelAdapter>[0]>, text: string) {
    const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, ...deps });
    const messages = [fakeUserMessage(text)];
    const options = { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0]! } as unknown as ChatModelRunOptions;
    const yields: ChatModelRunResult[] = [];
    for await (const r of runAdapter(adapter, options)) yields.push(r);
    return yields;
  }

  test("Incognito: the single-shot temporary choice rides the request once, and the reply streams as usual", async () => {
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "Sure.", sequence: 1 }, { type: "done", value: { reply: { text: "Sure." }, safety: SAFETY, turn_id: "t9", conversation_id: "c9" } }]));
    let armed = true;
    try {
      const yields = await collectWith({ consumeTemporary: () => { const was = armed; armed = false; return was ? true : undefined; } }, "hi");
      expect(lastText(yields)).toBe("Sure.");
      expect(env.turnBodies[0]).toMatchObject({ temporary: true });
      expect(armed).toBe(false);
    } finally {
      env.restore();
    }
  });

  test("a done event's crisis support rides on the reply's metadata, alongside the reply, not in place of it", async () => {
    const line = "If you're in crisis, call or text 988.";
    const support = { title: "Support is available", text: line, actions: [{ label: "Text 988", href: "sms:988" }] };
    const env = stubEnvironment(ndjsonStream([{ type: "delta", text: "I'm here with you.", sequence: 1 }, { type: "done", value: { reply: { text: "I'm here with you." }, safety: SAFETY, crisis_resources: line, crisis_support: support, turn_id: "t8", conversation_id: "c8" } }]));
    try {
      const yields = await collectWith({}, "I feel awful");
      expect(lastText(yields)).toBe("I'm here with you.");
      const custom = yields.map((y) => y.metadata?.custom as { crisisSupport?: unknown } | undefined).filter(Boolean).at(-1);
      expect(custom?.crisisSupport).toEqual(support);
    } finally {
      env.restore();
    }
  });

  test("released text reaches the screen piece by piece as it arrives: no client-side buffering or re-splitting", async () => {
    const { stream, release } = staggeredNdjsonStream([{ type: "delta", text: "Half a sen", sequence: 1 }], [{ type: "delta", text: "tence.", sequence: 2 }, { type: "done", value: { reply: { text: "Half a sentence." }, safety: SAFETY, turn_id: "t7", conversation_id: "c7" } }]);
    const env = stubEnvironment(stream);
    try {
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null }, speakReplies: false });
      const messages = [fakeUserMessage("hi")];
      const run = runAdapter(adapter, { messages, runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => messages[0]! } as unknown as ChatModelRunOptions);
      const first = await run.next();
      expect(first.value?.content?.[0]).toMatchObject({ type: "text", text: "Half a sen" });
      release();
      for await (const _ of run) void _;
    } finally {
      env.restore();
    }
  });
});

// GENUI-03b: a package's answer blocks (the hub's `block` events) become
// `answer_block` data parts, in tool-call order, before the reply text.
describe("createChatModelAdapter answer blocks (GENUI-03b)", () => {
  // The hub stamps where each block goes (GENUI-13c); these are ready before any text, so they sit at paragraph 0.
  const [sheet, table, chart] = SHOWCASE_BLOCKS.slice(0, 3).map((block) => ({ ...block, after_paragraph: 0 })) as [(typeof SHOWCASE_BLOCKS)[number], (typeof SHOWCASE_BLOCKS)[number], (typeof SHOWCASE_BLOCKS)[number]];
  const blockPart = (block: unknown) => ({ type: "data" as const, name: "answer_block", data: block });

  test("block events render as answer_block parts in tool-call order, above the text, live", async () => {
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "products", args: {}, call_id: "call-1" },
        { t: "tool_result", call_id: "call-1", package_id: "products", outcome: { text: "ok" } },
        { t: "block", call_id: "call-1", block: sheet },
        { t: "tool_call", package_id: "recipes", args: {}, call_id: "call-2" },
        { t: "tool_result", call_id: "call-2", package_id: "recipes", outcome: { text: "ok" } },
        { t: "block", call_id: "call-2", block: table },
        { type: "delta", text: "Here you go." },
        { type: "done", value: { turn_id: "turn-blocks1", reply: { text: "Here you go." }, source: "model", safety: SAFETY, blocks: [sheet, table] } },
      ]),
    );
    try {
      const { yields, error } = await collect([fakeUserMessage("show me")]);
      expect(error).toBeUndefined();
      // Mid-stream, before any text: both blocks are already in the message.
      const mid = yields.find((y) => JSON.stringify(y.content ?? []).includes(table!.id));
      expect(mid?.content?.filter((p) => p.type === "data")).toEqual([blockPart(sheet), blockPart(table)]);
      const last = yields[yields.length - 1];
      expect(last?.content?.map((p) => (p.type === "data" ? `data:${(p.data as { id: string }).id}` : p.type))).toEqual(["tool-call", `data:${sheet!.id}`, `data:${table!.id}`, "text"]);
    } finally {
      env.restore();
    }
  });

  // GENUI-13c: a block event that arrives between two released pieces is one data part in place, and the settled message
  // is the same parts a reload builds from the stored turn.
  test("a block stamped after_paragraph 1 lands between the two paragraphs, live and settled", async () => {
    const stamped = { ...sheet, after_paragraph: 1 };
    const env = stubEnvironment(
      ndjsonStream([
        { type: "delta", text: "First paragraph.\n\n" },
        { t: "block", call_id: "call-1", block: stamped },
        { type: "delta", text: "Second paragraph." },
        { type: "done", value: { turn_id: "turn-blocks3", reply: { text: "First paragraph.\n\nSecond paragraph." }, source: "model", safety: SAFETY, blocks: [stamped] } },
      ]),
    );
    try {
      const { yields, error } = await collect([fakeUserMessage("show me")]);
      expect(error).toBeUndefined();
      const shape = (content: readonly { type: string; text?: string; data?: unknown }[] | undefined) =>
        (content ?? []).map((p) => (p.type === "data" ? `data:${(p.data as { id: string }).id}` : `${p.type}:${p.text}`));
      const last = yields[yields.length - 1];
      expect(shape(last?.content as never)).toEqual(["text:First paragraph.", `data:${sheet.id}`, "text:Second paragraph."]);
      // Mid-stream, once the block has arrived, it is already between the text before it and the text after it.
      const withBlock = yields.find((y) => JSON.stringify(y.content ?? []).includes(sheet.id));
      expect(shape(withBlock?.content as never).slice(0, 2)).toEqual(["text:First paragraph.", `data:${sheet.id}`]);
    } finally {
      env.restore();
    }
  });

  test("an unknown block kind is dropped and the reply still completes", async () => {
    const unknown = { ...chart, id: "blk-zzzzzz", kind: "hologram" };
    const env = stubEnvironment(
      ndjsonStream([
        { t: "tool_call", package_id: "energy", args: {}, call_id: "call-1" },
        { t: "tool_result", call_id: "call-1", package_id: "energy", outcome: { text: "ok" } },
        { t: "block", call_id: "call-1", block: unknown },
        { t: "block", call_id: "call-1", block: sheet },
        { type: "delta", text: "Still answered." },
        { type: "done", value: { turn_id: "turn-blocks2", reply: { text: "Still answered." }, source: "model", safety: SAFETY } },
      ]),
    );
    try {
      const { yields, error } = await collect([fakeUserMessage("show me")]);
      expect(error).toBeUndefined();
      const last = yields[yields.length - 1];
      expect(last?.content?.filter((p) => p.type === "data")).toEqual([blockPart(sheet)]);
      expect(last?.content?.at(-1)).toEqual({ type: "text", text: "Still answered." });
    } finally {
      env.restore();
    }
  });

  // CHAT-QUEUE-02: Send now stops the reply on the hub; the stream's turn_cancelled must read as stopped so the queue moves on.
  test("a turn the hub cancelled reads as a stopped run, not a failed reply", async () => {
    const original = globalThis.fetch;
    (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
    const replyStates: string[] = [];
    try {
      const { error } = await collect([fakeUserMessage("Tell me a story")], undefined, undefined, undefined, undefined, undefined, {
        openStream: () => Promise.reject(new ApiError("cancelled", 409, "turn_cancelled")),
        onReplyState: (state) => replyStates.push(state),
      });
      expect((error as Error | undefined)?.name).toBe("AbortError");
      expect(replyStates).not.toContain("error");
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("PREP-42: the local-coder pick travels with the turn", () => {
  async function bodyFor(pick: Parameters<typeof setPick>[0]): Promise<{ code_pick?: unknown }> {
    let body: { code_pick?: unknown } = {};
    const originalFetch = globalThis.fetch;
    globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/api/turn/stream")) body = JSON.parse(String(init?.body ?? "{}"));
      return Promise.resolve(new Response(ndjsonStream([{ type: "done", value: { reply: { text: "ok" }, source: "model", safety: SAFETY } }]), { status: 200, headers: ASSISTANT_STREAM_HEADERS }));
    }) as unknown as typeof fetch;
    try {
      (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
      setPick(pick);
      const adapter = createChatModelAdapter({ consumeThinking: () => false, consumeSupersedes: () => undefined, turnSchedulerRef: { current: null } });
      const options = { messages: [fakeUserMessage("fix it")], runConfig: {}, abortSignal: new AbortController().signal, context: {}, unstable_getMessage: () => fakeUserMessage("fix it") } as unknown as ChatModelRunOptions;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      for await (const _ of runAdapter(adapter, options)) { /* drain */ }
      return body;
    } finally { globalThis.fetch = originalFetch; resetPickStore(); }
  }
  const local = { kind: "code" as const, agent: "local" as const, model: "boost", effort: "medium" as const };

  test("a local coder pick sends its level and permission", async () => {
    expect((await bodyFor({ choice: local, permission: "auto_edit" })).code_pick).toEqual({ tier: "boost", mode: "auto_edit" });
  });
  test("Auto and an outside agent send nothing", async () => {
    expect((await bodyFor({ choice: { kind: "auto" }, permission: "auto_edit" })).code_pick).toBeUndefined();
    expect((await bodyFor({ choice: { ...local, agent: "codex" }, permission: "ask" })).code_pick).toBeUndefined();
  });
});
