// YT-INSIGHTS: one video, six useful reads. The source may be any saved video (a family-made clip too), so the prompts
// never name a platform. Every string that reaches the viewer passes safe() before it leaves here.
import { z } from "zod";
import type { PersonRow } from "@/types";
import { generated, safe } from "../youtubeExtras";

export const INSIGHT_KINDS = ["worth_it", "study_notes", "clips", "facts", "related_topics", "filler"] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];

type Cue = { start_s: number; end_s: number; text: string };
export type InsightSource = { title: string; description?: string | null; duration: number; cues: Cue[] };

const worthIt = z.object({ verdict: z.string(), reason: z.string() });
const studyNotes = z.object({ notes: z.array(z.string()) });
const clips = z.object({ clips: z.array(z.object({ start_s: z.number(), end_s: z.number(), title: z.string() })) });
const facts = z.object({ facts: z.array(z.object({ seconds: z.number(), text: z.string() })) });
const relatedTopics = z.object({ topics: z.array(z.string()) });
const filler = z.object({ ranges: z.array(z.object({ start_s: z.number(), end_s: z.number() })) });

const KIND_SCHEMA: Record<InsightKind, z.ZodTypeAny> = { worth_it: worthIt, study_notes: studyNotes, clips, facts, related_topics: relatedTopics, filler };

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;

/** Rows for the watch page's Worth it? tab: one row from the worth_it read. */
export async function worthRows(person: PersonRow, source: InsightSource): Promise<Array<{ id: string; title: string; text: string }>> {
  const result = await videoInsight({ person, source, kind: "worth_it" });
  if (!result || typeof result !== "object") return [];
  const { verdict, reason } = result as { verdict: string; reason: string };
  return [{ id: "worth", title: verdict, text: reason }];
}

/** Rows for the Study tab: one per note, then one per related topic. */
export async function studyRows(person: PersonRow, source: InsightSource): Promise<Array<{ id: string; title: string; text: string }>> {
  const [notes, topics] = await Promise.all([videoInsight({ person, source, kind: "study_notes" }), videoInsight({ person, source, kind: "related_topics" })]);
  const noteList = notes && typeof notes === "object" && Array.isArray((notes as { notes?: unknown }).notes) ? (notes as { notes: string[] }).notes : [];
  const topicList = topics && typeof topics === "object" && Array.isArray((topics as { topics?: unknown }).topics) ? (topics as { topics: string[] }).topics : [];
  return [
    ...noteList.map((note, index) => ({ id: `note-${index}`, title: "Note", text: note })),
    ...topicList.map((topic, index) => ({ id: `topic-${index}`, title: "Topic to explore", text: topic })),
  ];
}

/** Rows for the Clips tab: the clips first, then the stated facts, each titled with its second. */
export async function clipsRows(person: PersonRow, source: InsightSource): Promise<Array<{ id: string; title: string; seconds: number }>> {
  const [clipResult, factResult] = await Promise.all([videoInsight({ person, source, kind: "clips" }), videoInsight({ person, source, kind: "facts" })]);
  const clipList = clipResult && typeof clipResult === "object" && Array.isArray((clipResult as { clips?: unknown }).clips) ? (clipResult as { clips: Array<{ start_s: number; end_s: number; title: string }> }).clips : [];
  const factList = factResult && typeof factResult === "object" && Array.isArray((factResult as { facts?: unknown }).facts) ? (factResult as { facts: Array<{ seconds: number; text: string }> }).facts : [];
  return [
    ...clipList.map((clip, index) => ({ id: `clip-${index}`, title: `${clock(clip.start_s)} ${clip.title}`, seconds: clip.start_s })),
    ...factList.map((fact, index) => ({ id: `fact-${index}`, title: `${clock(fact.seconds)} ${fact.text}`, seconds: fact.seconds })),
  ];
}

const INSTRUCTION: Record<InsightKind, string> = {
  worth_it: "Say whether this video is worth watching and why. Return JSON {verdict, reason}.",
  study_notes: "Write short study notes from this video. Return JSON {notes: [string]}.",
  clips: "Pick the most useful moments as clips. Return JSON {clips: [{start_s, end_s, title}]}.",
  facts: "List concrete facts stated in this video with their second. Return JSON {facts: [{seconds, text}]}.",
  related_topics: "Name topics a viewer could explore next. Return JSON {topics: [string]}.",
  filler: "Mark stretches that are filler or padding. Return JSON {ranges: [{start_s, end_s}]}.",
};

/** Accepts a bare object or one ```json fence around it. */
function parseJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/);
  return JSON.parse(fenced?.[1] ?? trimmed);
}

export async function videoInsight(input: { person: PersonRow; source: InsightSource; kind: InsightKind }): Promise<unknown> {
  const { person, source, kind } = input;
  if (!source.cues.length) return null;
  const data = [`Title: ${source.title}`, `Duration seconds: ${source.duration}`, ...(source.description ? [`Description: ${source.description}`] : []), ...source.cues.map((cue) => `[${cue.start_s}-${cue.end_s}] ${cue.text}`)].join("\n");
  const text = await generated(person, `${INSTRUCTION[kind]} All times are seconds within 0..${source.duration}.`, data);
  if (!text) return null;
  let parsed: unknown;
  try { parsed = parseJson(text); } catch { return null; }
  const result = KIND_SCHEMA[kind].safeParse(parsed);
  if (!result.success) return null;
  const value = result.data as Record<string, unknown>;
  const limit = source.duration;
  const stringsOf = (items: unknown): string[] => Array.isArray(items) ? items.filter((item): item is string => typeof item === "string") : [];
  // Every returned string goes through safe(); unsafe ones drop, and an empty result is null.
  const keepStrings = (items: unknown): string[] => stringsOf(items).filter((item) => safe(person, item));
  switch (kind) {
    case "worth_it": {
      const verdict = keepStrings([value.verdict])[0];
      const reason = keepStrings([value.reason])[0];
      return verdict !== undefined && reason !== undefined ? { verdict, reason } : null;
    }
    case "study_notes": {
      const notes = keepStrings(value.notes);
      return notes.length ? { notes } : null;
    }
    case "clips": {
      const list = Array.isArray(value.clips) ? value.clips : [];
      const picked = list.filter((clip) => Number.isFinite(clip.start_s) && Number.isFinite(clip.end_s) && clip.start_s >= 0 && clip.end_s <= limit && clip.end_s > clip.start_s && safe(person, clip.title)).map((clip) => ({ start_s: clip.start_s, end_s: clip.end_s, title: clip.title }));
      return picked.length ? { clips: picked } : null;
    }
    case "facts": {
      const list = Array.isArray(value.facts) ? value.facts : [];
      const picked = list.filter((fact) => Number.isInteger(fact.seconds) && fact.seconds >= 0 && fact.seconds <= limit && safe(person, fact.text)).map((fact) => ({ seconds: fact.seconds, text: fact.text }));
      return picked.length ? { facts: picked } : null;
    }
    case "related_topics": {
      const topics = keepStrings(value.topics);
      return topics.length ? { topics } : null;
    }
    case "filler": {
      const list = Array.isArray(value.ranges) ? value.ranges : [];
      const picked = list.filter((range) => Number.isFinite(range.start_s) && Number.isFinite(range.end_s) && range.start_s >= 0 && range.end_s <= limit && range.end_s > range.start_s).map((range) => ({ start_s: range.start_s, end_s: range.end_s }));
      return picked.length ? { ranges: picked } : null;
    }
  }
}
