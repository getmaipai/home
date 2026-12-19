// PERCEPT-25 (rules I5 and I8): answering a picture question asked in chat. Library only, chat does not call it yet, and the caller supplies the
// age gates. What Home remembers is checked first and answers straight away; otherwise the investigate loop runs with the screen look as one of
// its checks. An upload teaches nothing, so rememberThing is never called here. A fingerprint that fails skips memory and costs nothing else.

import { investigate } from "@/lib/perception/investigate";
import { lookAtScreen, screenEvidence, type ScreenDeps } from "@/lib/perception/privateScreen";
import { recallThing, type ThingFingerprint } from "@/lib/perception/thingMemory";

export type UploadDeps = {
  /** PERCEPT-62: the companion this chat belongs to; only what was taught to it is recalled. */
  companion: string | null;
  now(): number;
  fingerprint(picture: Uint8Array): Promise<ThingFingerprint>;
  screen: ScreenDeps;
  search(query: string): Promise<{ guess: string; confidence: number } | null>;
  maySearch(): boolean;
  mayName(name: string): boolean;
};

export type UploadAnswer = {
  answer: string | null;
  sure: boolean;
  from: "memory" | "looking";
  withheld: boolean;
  failed: string[];
};

/** The name of a remembered thing: the brand in front when there is one, the kind alone when there is not. */
function nameOf(thing: { kind: string; brand: string | null }): string {
  return thing.brand && thing.brand.length > 0 ? `${thing.brand} ${thing.kind}` : thing.kind;
}

/** Answers what a picture shows: a remembered thing when one matches, otherwise whatever the loop finds. */
export async function answerUpload(picture: Uint8Array, deps: UploadDeps): Promise<UploadAnswer> {
  const failed: string[] = [];

  let fingerprint: ThingFingerprint | null = null;
  try {
    fingerprint = await deps.fingerprint(picture);
  } catch {
    fingerprint = null;
    failed.push("fingerprint");
  }

  const remembered = fingerprint ? recallThing(deps.companion, fingerprint.embedding, fingerprint.model_id, fingerprint.model_sha256) : null;

  if (remembered) {
    const name = nameOf(remembered);
    if (!deps.mayName(name)) {
      return { answer: null, sure: false, from: "memory", withheld: true, failed };
    }
    return { answer: name, sure: true, from: "memory", withheld: false, failed };
  }

  const looked = await investigate({
    now: deps.now,
    maySearch: deps.maySearch,
    mayName: deps.mayName,
    search: deps.search,
    checks: [
      {
        name: "screen",
        cost: 1,
        async run() {
          const look = await lookAtScreen(picture, deps.screen);
          return { evidence: screenEvidence(look) };
        },
      },
    ],
  });

  return {
    answer: looked.answer,
    sure: looked.sure,
    from: "looking",
    withheld: looked.withheld,
    failed: [...failed, ...looked.failed],
  };
}