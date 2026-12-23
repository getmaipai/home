import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { createHouseholdCompanion, deleteHouseholdCompanion, setHouseholdCompanionStatus, updateHouseholdCompanion } from "@/lib/householdCompanions";
import {
  PERSONAS,
  PERSONA_IDS,
  reloadPersonas,
  DEFAULT_PERSONA,
  DEFAULT_PERSONA_ID,
  resolvePersona,
  composePersonaPrompt,
  INFORMATION_HANDLING_POLICY,
  INFORMATION_HANDLING_POLICY_WRITTEN,
  WRITTEN_VOICE_POLICY,
  WRITTEN_VOICE_PROSE,
  FORMALITY_FRAGMENT_WRITTEN,
  COMPLEXITY_FRAGMENT_WRITTEN,
  ENGAGEMENT_FRAGMENT_WRITTEN,
  FILLER_FRAGMENT_WRITTEN,
} from "@/lib/persona";
import { loadManifestOnly } from "@/lib/plugins";
import { readFileSync } from "node:fs";
import { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";

const companionRoot = join(process.env.MAIPAI_DATA_DIR!, "companions");
const rivetManifest = loadManifestOnly("rivet");
if (!rivetManifest.ok || !rivetManifest.value.companion) throw new Error("rivet fixture is unavailable");

describe("the persona catalog", () => {
  test("every persona has a unique id, and the default id resolves to a real entry", () => {
    const ids = PERSONAS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PERSONA_IDS).toEqual(ids);
    expect(PERSONAS.find((p) => p.id === DEFAULT_PERSONA_ID)).toBe(DEFAULT_PERSONA);
  });

  test("Tessa is a bundled all-ages companion with valid still-only animation states", () => {
    const manifest = PackageManifest.parse(JSON.parse(readFileSync(new URL("../packages/tessa/manifest.json", import.meta.url), "utf8")));
    expect(PERSONA_IDS).toContain("tessa");
    expect(PERSONAS.find((persona) => persona.id === "tessa")).toMatchObject({ display_name: "Tessa", audience: "all" });
    expect(Object.values(manifest.companion!.animation!.states)).toHaveLength(4);
    expect(Object.values(manifest.companion!.animation!.states).every((state) => Boolean(state.still) && !("h264" in state))).toBe(true);
  });

  test("drafts stay out, ready companions reload in place with fresh fields, and deletion removes them", () => {
    rmSync(companionRoot, { recursive: true, force: true });
    const created = createHouseholdCompanion(rivetManifest.value.companion!, { display_name: "Jesse" });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    reloadPersonas();
    expect(PERSONAS.some((persona) => persona.id === created.value.id)).toBe(false);

    const ready = setHouseholdCompanionStatus(created.value.id, "ready");
    expect(ready.ok).toBe(true);
    reloadPersonas();
    const persona = PERSONAS.find((entry) => entry.id === created.value.id);
    expect(persona).toBeDefined();
    expect(PERSONA_IDS).toContain(created.value.id);
    if (!persona) return;

    const edit = updateHouseholdCompanion(created.value.id, { tagline: "A changed line", formality: "formal" });
    expect(edit.ok).toBe(true);
    reloadPersonas();
    expect(PERSONAS.find((entry) => entry.id === created.value.id)).toBe(persona);
    expect(persona.tagline).toBe("A changed line");
    expect(persona.formality).toBe("formal");

    expect(deleteHouseholdCompanion(created.value.id)).toBe(true);
    reloadPersonas();
    expect(PERSONAS.some((entry) => entry.id === created.value.id)).toBe(false);
    expect(PERSONA_IDS).not.toContain(created.value.id);
    rmSync(companionRoot, { recursive: true, force: true });
    reloadPersonas();
  });
});

describe("resolvePersona", () => {
  test("a known id resolves to its real persona", () => {
    const tutor = resolvePersona("tutor");
    expect(tutor.id).toBe("tutor");
  });

  test("an unknown id, undefined, or a non-string value all fall back to the default - never a broken or empty persona", () => {
    expect(resolvePersona("not-a-real-persona")).toBe(DEFAULT_PERSONA);
    expect(resolvePersona(undefined)).toBe(DEFAULT_PERSONA);
    expect(resolvePersona(42)).toBe(DEFAULT_PERSONA);
    expect(resolvePersona(null)).toBe(DEFAULT_PERSONA);
  });
});

describe("composePersonaPrompt", () => {
  test("the default persona talks casually, briefly, and without pushing follow-ups", () => {
    const prompt = composePersonaPrompt(DEFAULT_PERSONA);
    expect(prompt).toContain("contractions");
    expect(prompt).toContain("answer the exact question then stop");
  });

  // A code review (2026-09-05) found this cap - real in the old
  // NATURAL_REGISTER_POLICY this replaced - had silently disappeared
  // once its one sentence got split across formality and engagement:
  // every household member on the default persona (the common case)
  // lost brevity control entirely. Every engagement level keeps its own
  // proportional length cap now, not just "brief".
  test("every engagement level keeps some real length control - none of them is unboundedly long", () => {
    expect(composePersonaPrompt(resolvePersona("default"))).toContain("a sentence or two");
    expect(composePersonaPrompt({ ...DEFAULT_PERSONA, engagement: "balanced" })).toContain("just a few sentences");
    expect(composePersonaPrompt({ ...DEFAULT_PERSONA, engagement: "curious" })).toContain("not too long");
  });

  test("a formal persona never gets the contraction instruction, and does get the no-contractions one", () => {
    const tutor = resolvePersona("tutor");
    const prompt = composePersonaPrompt(tutor);
    expect(prompt).toContain("without contractions");
    expect(prompt).not.toContain("use contractions");
  });

  test("a curious-engagement persona is instructed to follow up on something personal or emotional", () => {
    const buddy = resolvePersona("buddy");
    expect(composePersonaPrompt(buddy)).toContain("ask a brief, genuine follow-up");
  });

  test("changing exactly one dimension changes the composed prompt", () => {
    const base = resolvePersona("default");
    const morFormal = { ...base, formality: "formal" as const };
    expect(composePersonaPrompt(base)).not.toBe(composePersonaPrompt(morFormal));
  });

  test("never asks the model to insert filler words into a confident answer - filler_density stays about discourse-marker casualness, not literal disfluency", () => {
    const pal = resolvePersona("pal"); // filler_density: "frequent"
    const prompt = composePersonaPrompt(pal);
    expect(prompt.toLowerCase()).not.toContain("um");
    expect(prompt.toLowerCase()).not.toContain('"uh"');
  });

  // Step 8 (session-a-intelligence.md): every bundled companion package
  // sets `examples` (manifest.schema.json's own "3 to 5 lines in the
  // character's own voice"), so the few-shot block should appear for
  // every real persona, not just be reachable in principle.
  // OUT-01: dash lines, no quotation marks (the quoted form was the
  // prompt's format echoed back as stray quotes in replies).
  test("every real persona's own examples appear in its composed prompt as dash lines, never quoted", () => {
    for (const persona of PERSONAS) {
      expect(persona.examples?.length ?? 0).toBeGreaterThanOrEqual(3);
      const prompt = composePersonaPrompt(persona);
      for (const example of persona.examples!.slice(0, 3)) {
        expect(prompt).toContain(`- ${example}`);
        expect(prompt).not.toContain(`"${example}"`);
      }
    }
  });

  test("a persona with no examples at all composes without a dangling few-shot header", () => {
    const prompt = composePersonaPrompt({ ...DEFAULT_PERSONA, examples: undefined });
    expect(prompt).not.toContain("Some examples of how you talk");
  });
});

describe("INFORMATION_HANDLING_POLICY", () => {
  test("is a real, non-empty, persona-independent policy - the same string regardless of which persona composed it", () => {
    expect(INFORMATION_HANDLING_POLICY.length).toBeGreaterThan(0);
    expect(INFORMATION_HANDLING_POLICY).toContain("Hedge to the certainty");
  });
});

// The written prompt on tier 1, decided (dev.md, the coordinator's own
// design record, 2026-09-23): every shape that added persona or policy
// prose to the written-adult prompt measured 0.12x to 0.48x the bare
// floor; the two that ever cleared close to it (the ceiling, arm e's
// own no-prose variant) both lacked it entirely. While WRITTEN_VOICE_
// PROSE is false, composePersonaPrompt(persona, "written") returns ""
// for every persona (rule 14; the COMP-07 card was removed) - the
// written dial/policy twins (FORMALITY_FRAGMENT_WRITTEN and the rest,
// still exported below) stay declared for WRITTEN-VOICE-TIER-01 to turn
// on once a bigger tier measures them clearing the bar, but this
// function never reaches them while the switch is off.
describe("composePersonaPrompt written class (PREFIX-CLASS-01, decided)", () => {
  test("WRITTEN_VOICE_PROSE is off", () => {
    expect(WRITTEN_VOICE_PROSE).toBe(false);
  });

  test("while the switch is off: empty for every persona, because companion voice is never written-prompt prose (rule 14)", () => {
    for (const persona of PERSONAS) expect(composePersonaPrompt(persona, "written")).toBe("");
  });

  test("the written dial/policy twins still exist as real, non-empty, third-person text - reachable directly, just not through this function while the switch is off", () => {
    expect(FORMALITY_FRAGMENT_WRITTEN[DEFAULT_PERSONA.formality]).toContain("The reply reads in a relaxed, friendly tone");
    expect(COMPLEXITY_FRAGMENT_WRITTEN[DEFAULT_PERSONA.complexity]).toContain("The reply uses plain, everyday language");
    expect(ENGAGEMENT_FRAGMENT_WRITTEN[DEFAULT_PERSONA.engagement]).toContain("The reply answers the exact question completely, then stops");
    expect(FILLER_FRAGMENT_WRITTEN[DEFAULT_PERSONA.filler_density]).toContain("The reply's wording is clean and direct");
    expect(INFORMATION_HANDLING_POLICY_WRITTEN.length).toBeGreaterThan(0);
    expect(WRITTEN_VOICE_POLICY.length).toBeGreaterThan(0);
    for (const fragment of Object.values(FORMALITY_FRAGMENT_WRITTEN)) {
      expect(fragment.toLowerCase()).not.toContain("relaxed message"); // PARITY-BISECT-02's own lowercase-register finding
    }
  });

  test("the spoken class is untouched: composePersonaPrompt(persona) with no surfaceClass, or explicit \"spoken\", still carries the old instructive wording", () => {
    expect(composePersonaPrompt(DEFAULT_PERSONA)).toContain("Talk the way a person actually talks in a relaxed conversation");
    expect(composePersonaPrompt(DEFAULT_PERSONA, "spoken")).toContain("Talk the way a person actually talks in a relaxed conversation");
    expect(composePersonaPrompt(DEFAULT_PERSONA, "spoken")).not.toContain(INFORMATION_HANDLING_POLICY_WRITTEN);
    expect(composePersonaPrompt(DEFAULT_PERSONA, "spoken")).not.toContain(WRITTEN_VOICE_POLICY);
  });
});

describe("VOICE-CARD-01: the compact voice card on every spoken path", () => {
  const nana = { ...DEFAULT_PERSONA, id: "nana", display_name: "Nana", behavior: ["Nurturing southern grandmother.", "Treats everyone like her own children.", "Warm, patient, a little teasing.", "Says sweetie or honey now and then.", "Never scolds.", "Extra trait six.", "Extra trait seven."], examples: ["Sure, sweetie.", "Well, bless your heart.", "Come on in, honey.", "Fourth line.", "Fifth line."] };
  test("keeps 3 to 5 traits and at most 3 example lines", () => {
    const prompt = composePersonaPrompt(nana);
    expect(prompt).toContain("Sure, sweetie.");
    expect(prompt).not.toContain("Extra trait six");
    expect(prompt).not.toContain("Fourth line");
  });
  test("tells the model pet names and signature phrases appear about one reply in three, and the voice stays on short replies", () => {
    const prompt = composePersonaPrompt(nana);
    expect(prompt).toMatch(/about one reply in three/i);
    expect(prompt).toMatch(/short replies|confirmations/i);
    expect(prompt).toMatch(/never break character/i);
  });
  test("the default persona gets no card", () => {
    expect(composePersonaPrompt({ ...DEFAULT_PERSONA, behavior: undefined, examples: undefined })).not.toMatch(/one reply in three/i);
  });
});
