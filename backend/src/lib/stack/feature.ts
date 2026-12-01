// ACTIVITY-02: which part of Home is asking the Stack, so the Stack's Activity page can say "MaiPai Home: Podcasts" instead of only
// "MaiPai Home". A plain label per request, taken from the API path; never a person. The one header is added with the caller header
// (caller.ts), so no Stack call site names it. The Stack honours the label only with Home's token and only as a short plain word.
import { AsyncLocalStorage } from "node:async_hooks";
import type { MiddlewareHandler } from "hono";

export const STACK_FEATURE_HEADER = "x-maipai-feature";

const FEATURES: ReadonlyArray<readonly [string, string]> = [
  ["/api/plugins/podcasts", "Podcasts"],
  ["/api/films", "Films"], ["/api/videos", "Films"], ["/api/productions", "Films"], ["/api/media-productions", "Films"],
  ["/api/music", "Music"],
  ["/api/pictures", "Pictures"], ["/api/image-edit", "Pictures"],
  ["/api/creations", "Creations"],
  ["/api/voice", "Voice"], ["/api/speech", "Voice"], ["/api/stt", "Voice"], ["/api/tts", "Voice"], ["/api/voiceover", "Voice"],
  ["/api/conversations", "Chat"], ["/api/turn", "Chat"], ["/api/llm", "Chat"], ["/api/composer", "Chat"],
  ["/api/browser", "Browser"],
];

/** The feature word for an API path, or null when no part of Home owns it. */
export function featureOfPath(path: string): string | null {
  for (const [prefix, word] of FEATURES) if (path === prefix || path.startsWith(`${prefix}/`)) return word;
  return null;
}

const store = new AsyncLocalStorage<string | null>();
export const currentStackFeature = (): string | null => store.getStore() ?? null;
/** Runs `fn` as work for a named feature (for a background job that no request started). */
export const withStackFeature = <T>(feature: string, fn: () => T): T => store.run(feature, fn);

export const stackFeatureContext: MiddlewareHandler = async (c, next) => {
  await store.run(featureOfPath(c.req.path), () => next());
};
