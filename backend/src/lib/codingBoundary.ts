// P2-T9 (decision 22): the context boundary. Whatever the companion knows or said (memory, its turns, its persona, its pictures) never becomes text
// in a coding agent's request. The one way across is the person's own "Send to agent" on a companion answer (lib/codingRouting.ts), which sends that
// one text, labeled, as the person's message. This file is the one definition of "the text an agent may be told about a thread": every place that
// turns transcript parts into agent input (the compaction context, the compact call) goes through it. Pure; imports no turn or session code.
import type { CodingMessageWire, CodingPart } from "@/lib/codingTranscript";

/** A part a companion wrote (a side answer or a shared picture). The agent never reads these. */
export const isCompanionPart = (part: CodingPart): boolean => "author" in part && part.author?.kind === "companion";

/** The text of one transcript message as an agent may read it: its own words and tool lines, never a companion part. "" when nothing is left. */
export const agentVisibleLine = (parts: CodingPart[]): string =>
  parts.filter((p) => !isCompanionPart(p)).map((p) => p.type === "text" ? p.text : p.type === "tool" ? `[${p.tool}: ${p.summary}]` : "").filter(Boolean).join(" ");

/** One `role: text` line per message for a thread handed to an agent; messages that only held companion parts leave no line. */
export const agentVisibleThread = (messages: CodingMessageWire[]): string =>
  messages.map((m) => { const line = agentVisibleLine(m.parts); return line ? `${m.role}: ${line}` : ""; }).filter(Boolean).join("\n\n");
