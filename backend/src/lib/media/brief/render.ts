import { StackRenderBrief } from "@maipai/spec/stack/ts/stack-make.js";
import type { z } from "zod";
import type { MediaBrief } from "./schema";
type StackRenderBriefValue = z.infer<typeof StackRenderBrief>;

const valueOf = (value: { value: string } | null): string | undefined => value?.value.trim() || undefined;
const joined = (...values: Array<{ value: string } | null>): string | undefined => {
  const parts = values.map(valueOf).filter((value): value is string => Boolean(value));
  return parts.length ? parts.join(", ") : undefined;
};
function clipped(text: string, max = 300): string {
  if (text.length <= max) return text;
  const prefix = text.slice(0, max + 1);
  const boundary = prefix.lastIndexOf(" ");
  return prefix.slice(0, boundary > 0 ? boundary : max).trimEnd();
}

export function renderBriefOf(brief: MediaBrief): StackRenderBriefValue | null {
  const subjectParts = [
    ...brief.subject.people.map((person) => person.look ? `${person.name}, ${clipped(person.look)}` : person.name),
    ...brief.subject.things.map((thing) => thing.value),
  ].filter((part) => part.trim());
  const actions = brief.action.steps.slice(0, 3).map((step) => step.text.value).filter((text) => text.trim()).slice(0, 3);
  const moodCues = brief.mood.physical_cues.map((cue) => cue.value).filter((text) => text.trim()).slice(0, 3);
  const candidate = {
    v: 1 as const,
    ...(subjectParts.length ? { subject: clipped(subjectParts.join("; ")) } : {}),
    ...(actions.length ? { action: actions.map((text) => clipped(text)) } : {}),
    ...(joined(brief.setting.place, brief.setting.time_of_day, brief.setting.weather_air) ? { setting: joined(brief.setting.place, brief.setting.time_of_day, brief.setting.weather_air) } : {}),
    ...(joined(brief.light.source, brief.light.direction, brief.light.quality, brief.light.warmth) ? { light: joined(brief.light.source, brief.light.direction, brief.light.quality, brief.light.warmth) } : {}),
    ...(brief.camera.framing || brief.camera.angle || brief.camera.move ? { camera: {
      ...(joined(brief.camera.framing, brief.camera.lens_feel) ? { framing: joined(brief.camera.framing, brief.camera.lens_feel) } : {}),
      ...(valueOf(brief.camera.angle) ? { angle: valueOf(brief.camera.angle) } : {}),
      ...(valueOf(brief.camera.move) ? { move: valueOf(brief.camera.move) } : {}),
    } } : {}),
    ...(joined(brief.look.style, brief.look.grade) ? { look: joined(brief.look.style, brief.look.grade) } : {}),
    ...(moodCues.length ? { mood_cues: moodCues.map((text) => clipped(text)) } : {}),
    ...(brief.constraints.avoid.length ? { avoid: brief.constraints.avoid.slice(0, 8).map((text) => clipped(text, 80)) } : {}),
  };
  const parsed = StackRenderBrief.safeParse(candidate);
  if (!parsed.success) throw new Error(`The rendered prompt brief is invalid (${parsed.error.issues[0]?.path.join(".") ?? "brief"}). Fix the brief values and try again.`);
  const { v: _version, ...parts } = parsed.data;
  return Object.keys(parts).length ? parsed.data : null;
}

export function soundSentenceOf(brief: MediaBrief): string | null {
  const ambience = valueOf(brief.sound.ambience);
  if (!ambience) return null;
  const initial = ambience[0]!.toLocaleUpperCase("en-US") + ambience.slice(1);
  const events = brief.sound.events.map((event) => event.value).filter((value) => value.trim());
  const extras = [...events, ...(typeof brief.sound.music === "object" ? [brief.sound.music.value] : [])];
  return `${initial}${extras.length ? `, with ${extras.join(" and ")}` : ""}.`;
}

/** Readable, model-neutral rendering for image routes whose wire contract accepts prompt text only. */
export function picturePromptOf(brief: MediaBrief): string {
  const render = renderBriefOf(brief);
  const parts: string[] = [];
  if (render?.look) parts.push(String(render.look));
  if (render?.subject) parts.push(String(render.subject));
  if (Array.isArray(render?.action)) parts.push(...render.action.map(String));
  if (render?.setting) parts.push(`Setting: ${String(render.setting)}.`);
  if (render?.light) parts.push(`Light: ${String(render.light)}.`);
  if (render?.camera && typeof render.camera === "object") {
    const camera = render.camera as Record<string, unknown>;
    parts.push(`Camera: ${[camera.framing, camera.angle, camera.move].filter(Boolean).join(", ")}.`);
  }
  if (render?.mood_cues && Array.isArray(render.mood_cues)) parts.push(...render.mood_cues.map((cue) => String(cue)));
  const sound = soundSentenceOf(brief);
  if (sound) parts.push(`Sound: ${sound}`);
  return parts.join(" ");
}

export function songExtrasOf(brief: MediaBrief): { style_words: string[]; bpm?: number; key?: string; language?: string } {
  if (!brief.music) return { style_words: [] };
  const raw = [brief.music.genre?.value, brief.music.mood?.value, ...brief.music.instruments.map((item) => item.value), ...brief.music.structure.map((item) => item.value)];
  const style_words = [...new Set(raw.map((item) => item?.trim()).filter((item): item is string => Boolean(item)))];
  return {
    style_words,
    ...(brief.music.tempo_bpm !== null ? { bpm: brief.music.tempo_bpm } : {}),
    ...(brief.music.key?.trim() ? { key: brief.music.key.trim() } : {}),
    ...(brief.music.language.trim() ? { language: brief.music.language.trim() } : {}),
  };
}
