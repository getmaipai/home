// PERCEPT-20 (rule I5): the screen is sorted before its text is read. The classifier and the
// reader are injected, nothing calls this yet, and unsure counts as private: no lines, no query.
import type { Evidence } from "./outboundWords";

export type ScreenVerdict = "media" | "private" | "unsure";

export type ScreenDeps = {
  classify(picture: Uint8Array): Promise<ScreenVerdict>;
  readText(picture: Uint8Array): Promise<{ lines: { text: string }[]; language: string }>;
};

export type ScreenLook = {
  screen: ScreenVerdict;
  lines: string[];
  language: string;
};

const VERDICTS: readonly string[] = ["media", "private", "unsure"];

/** Sorts the screen first. Anything but exactly "media" means nothing is read, and a throwing classifier is "unsure". */
export async function lookAtScreen(picture: Uint8Array, deps: ScreenDeps): Promise<ScreenLook> {
  let verdict: string;
  try {
    const said = await deps.classify(picture);
    verdict = typeof said === "string" && VERDICTS.includes(said) ? said : "private";
  } catch {
    verdict = "unsure";
  }

  if (verdict !== "media") {
    return { screen: verdict, lines: [], language: "und" };
  }

  try {
    const read = await deps.readText(picture);
    return {
      screen: "media",
      lines: read.lines.map((line) => line.text),
      language: read.language || "und",
    };
  } catch {
    return { screen: "media", lines: [], language: "und" };
  }
}

/** Turns the read words into evidence so buildOutboundQuery stays the only way to make a query. */
export function screenEvidence(look: ScreenLook): Evidence[] {
  return look.lines.map((text) => ({ kind: "screen_text" as const, text, screen: look.screen }));
}
