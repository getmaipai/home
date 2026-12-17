// PERCEPT-31: resolving a companion's presence block per surface.
//
// A persona's style dials say what comes out of its mouth; this says where its attention already is before anyone
// speaks. The manifest's own `companion.presence` block (spec's CompanionPresence) may leave anything out, so the
// vocab's `default_presence` fills each gap - an older package with no block at all reads as Company, normal pace,
// rare remarks, readily offered help. Chat has no camera, so it never sees an attention mode: only how the companion
// talks about a picture (interests, remarks, helps). Nothing here adds a permission field: the block copies exactly
// the named fields below, so two companions on one robot give two profiles with the same shape.
import type { CompanionPresence } from "@maipai/spec/gen/ts/companion-presence.js";
import attentionModesVocab from "@maipai/spec/vocab/attention-modes.json" with { type: "json" };
import { resolvePersona, type Persona } from "@/lib/persona";

/** Which surface resolves the block: a robot body holds attention modes; chat does not. */
export type PresenceSurface = "robot" | "chat";

/** What a robot reads: the attention mode held, how often the companion remarks unprompted, how readily it offers
 * help, and what it pays attention to inside its mode (empty when the manifest declares none). */
export interface RobotPresence {
  attention: NonNullable<CompanionPresence["attention"]>;
  remarks: CompanionPresence["remarks"];
  helps: CompanionPresence["helps"];
  interests: readonly string[];
}

/** What chat reads: no camera, so no attention mode - just how the companion talks about a picture. */
export interface ChatPresence {
  interests: readonly string[];
  remarks: CompanionPresence["remarks"];
  helps: CompanionPresence["helps"];
}

// The JSON import widens the vocab's words to string; the spec's own schema test holds them to the enums.
const DEFAULTS = attentionModesVocab.default_presence as Required<Pick<CompanionPresence, "attention" | "remarks" | "helps">>;

/** The persona's presence block resolved for one surface, with the vocab's `default_presence` filling every gap. */
export function presenceOf(persona: Persona, surface: PresenceSurface): RobotPresence | ChatPresence {
  const declared: Partial<CompanionPresence> = persona.presence ?? {};
  const interests = declared.interests ?? [];
  if (surface === "chat") return { interests, remarks: declared.remarks ?? DEFAULTS.remarks, helps: declared.helps ?? DEFAULTS.helps };
  return {
    attention: declared.attention ?? DEFAULTS.attention,
    remarks: declared.remarks ?? DEFAULTS.remarks,
    helps: declared.helps ?? DEFAULTS.helps,
    interests,
  };
}

/** By id: the household companion's profile for one surface. An unknown or unset id falls back to the default
 * persona's profile, the same way `resolvePersona()` itself does. */
export function companionPresenceFor(id: unknown, surface: PresenceSurface): RobotPresence | ChatPresence {
  return presenceOf(resolvePersona(id), surface);
}

/** PERCEPT-31 on the chat surface: one line naming what this companion notices in a picture, for a turn that carries
 * one. Null when the persona declares no presence block or declares no interests, so a caller can skip the line
 * entirely instead of sending an empty one. */
export function pictureInterestsNote(persona: Persona): string | null {
  const declared = persona.presence;
  if (!declared) return null;
  const interests = declared.interests ?? [];
  if (interests.length === 0) return null;
  return `When you look at this picture, you notice: ${interests.join(", ")}.`;
}
