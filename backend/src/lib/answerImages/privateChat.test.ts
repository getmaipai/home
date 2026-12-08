// BENCH-RERUN-01 defect: show_images started its picture pipeline (a Wikidata and image-search lookup that leaves the
// home with the subject as the query) in a chat that already held the person's own account data, so the private-chat
// brake on web search was bypassed. In such a chat the pipeline must not start any lookup.
import { afterEach, expect, test } from "bun:test";
import { __setAnswerImageDepsForTests } from "./select";
import { startAnswerImages } from "./turn";

afterEach(() => __setAnswerImageDepsForTests(null));

function stateWith(taint: { untrusted: boolean; private: boolean }) {
  return { answerImages: undefined, context: [], conversationTaint: taint, conversationId: "conv-private-test", actor: { id: "p-1", role: "adult" }, plan: { age_band: "adult" }, planBasis: undefined, toolEvents: [], placedBlocks: undefined, turnId: "t-1" } as never;
}

test("a chat that holds account data runs no picture lookup and reports the sources as unavailable", async () => {
  const lookups: string[] = [];
  __setAnswerImageDepsForTests({
    fetchJson: (async (url: string) => { lookups.push(String(url)); return {}; }) as never,
    imageSearch: (async (query: string) => { lookups.push(query); return []; }) as never,
  });
  const entry = startAnswerImages(stateWith({ untrusted: true, private: true }), "Padlock", "object", "call-1");
  await entry.done;
  expect(lookups).toEqual([]);
  expect(entry.trace?.skipped).toBe("offline");
  expect(entry.result).toBeUndefined();
});

test("a chat with no account data still looks pictures up", async () => {
  const lookups: string[] = [];
  __setAnswerImageDepsForTests({
    fetchJson: (async (url: string) => { lookups.push(String(url)); return {}; }) as never,
    imageSearch: (async (query: string) => { lookups.push(query); return []; }) as never,
  });
  const entry = startAnswerImages(stateWith({ untrusted: false, private: false }), "Padlock", "object", "call-2");
  await entry.done;
  expect(lookups.length).toBeGreaterThan(0);
});
