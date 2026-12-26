// P2-T9 (decisions 19, 20, 22): how a message in a coding chat is routed, the one way companion words reach an agent, and how a companion's picture
// reaches the project. See lib/codingBoundary.ts for the boundary itself (companion words never ride along in an agent's request).
//  - routeMessage: answer (the companion replies), task (a helper job) or code (start or steer the coding session). Code needs an adult whose Coding
//    access is on, and a project; a child or teen is only ever answer or task, forced or not (decision 20).
//  - appendCompanionAnswer: a companion reply is its own marked message in the thread. It never starts, queues behind, or cancels the agent's turn.
//  - sendToAgent: the person's explicit "Send to agent" on one companion answer: that text, labeled, goes as the person's message (queued if the agent is busy).
//  - addMediaToProject: copies one shared picture into the session's workspace, only when the person presses Add to project.
import { copyFileSync, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { audienceBand } from "@/lib/audience";
import { dataDir } from "@/lib/paths";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { appendCodingMessage, listCodingMessagesByIds } from "@/lib/codingTranscript";
import { isCompanionPart } from "@/lib/codingBoundary";
import { sendMessage } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

export type Route = "answer" | "task" | "code";

/** The label the agent sees in front of a text the person chose to send from the companion. One definition, used by the server and the tests. */
export const SEND_TO_AGENT_LABEL = "Sent by the person from their companion's answer:";

/** True only for an adult whose Coding access is on now, with a project attached. Everyone else is answer or task. */
export function mayRouteToCode(person: PersonRow, hasProject: boolean): boolean {
  return hasProject && audienceBand(person) === "adult" && codingSessionRefusal(person) === null;
}

/** Rule 1: no word list or classifier reads open-ended wording. The companion's own model call decides (it is passed in as `decide`); with none, the message is an answer. */
export const defaultDecide = (_text: string): Route => "answer";

const FORCE_PREFIX: Record<string, Route> = { code: "code", claude: "code", codex: "code", pi: "code", agent: "code", task: "task" };
/** `@code`, `@claude`, `@codex`, `@pi`, `@agent` force code; `@task` forces a task; any other `@name` addresses a companion and forces answer. */
export function forcedRouteOf(text: string): Route | null {
  const m = /^\s*@([\p{L}\p{N}_-]+)/u.exec(text); if (!m) return null;
  return FORCE_PREFIX[m[1]!.toLowerCase()] ?? "answer";
}

export function routeMessage(input: { person: PersonRow; text: string; hasProject: boolean; force?: Route | null; decide?: (text: string) => Route }): Route {
  const wanted = input.force ?? forcedRouteOf(input.text) ?? (input.decide ?? defaultDecide)(input.text);
  if (wanted === "code" && !mayRouteToCode(input.person, input.hasProject)) return "answer";
  return wanted;
}

/** A companion's reply, written between the agent's messages as its own marked message. It touches no turn: nothing is queued, stopped or waited on. */
export function appendCompanionAnswer(person: PersonRow, sessionId: string, answer: { companionId: string; text: string }): { id: string; seq: number } {
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const text = answer.text.trim(); if (!text) throw new CodingSessionError("bad_input", "The companion's answer was empty.");
  const { id, seq } = appendCodingMessage({ sessionId, personId: person.id, role: "agent", parts: [{ type: "text", text, author: { kind: "companion", id: answer.companionId } }] });
  return { id, seq };
}

/** "Send to agent" on one companion answer: exactly that message's text (or one text part of it), labeled, as the person's message. The server reads the text from the thread, never from the client. */
export function sendToAgent(person: PersonRow, sessionId: string, choice: { message_id: string; part_index?: number }): ReturnType<typeof sendMessage> {
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const message = listCodingMessagesByIds(person.id, sessionId, [choice.message_id])[0];
  if (!message) throw new CodingSessionError("not_found", "That message was not found in this session.");
  const parts = message.parts.map((part, index) => ({ part, index })).filter(({ part, index }) => isCompanionPart(part) && part.type === "text" && (choice.part_index === undefined || choice.part_index === index));
  const text = parts.map(({ part }) => (part.type === "text" ? part.text : "")).join("\n\n").trim();
  if (!text) throw new CodingSessionError("bad_input", "Only a companion's answer can be sent to the agent. Choose one of your companion's replies.");
  return sendMessage(person, sessionId, `${SEND_TO_AGENT_LABEL}\n${text}`);
}

/** The only folder a shared picture may come from: `media/` under the data folder. Open wiring point: the media library's own resolver replaces this through the `resolve` argument. */
export const sharedMediaRoot = (): string => path.join(dataDir, "media");
/** Resolves a shared picture's site path to a regular file under the media folder (symlinks resolved); null when it is missing, not a file, or points outside it. */
export function resolveSharedMedia(src: string): string | null {
  try {
    const root = realpathSync(sharedMediaRoot());
    const file = realpathSync(path.resolve(root, src.replace(/^\/+(media\/)?/, "")));
    return file.startsWith(root + path.sep) && statSync(file).isFile() ? file : null;
  } catch { return null; }
}

/** "Add to project": copies one companion picture into the session's workspace under assets/. Only this action puts media there. Returns the project-relative path. */
export function addMediaToProject(person: PersonRow, sessionId: string, choice: { message_id: string; part_index: number }, resolve: (src: string) => string | null = resolveSharedMedia): { path: string } {
  const refusal = codingSessionRefusal(person); if (refusal) throw new CodingSessionError("not_allowed", refusal);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const part = listCodingMessagesByIds(person.id, sessionId, [choice.message_id])[0]?.parts[choice.part_index];
  if (!part || part.type !== "image" || part.action !== "add_to_project") throw new CodingSessionError("bad_input", "That picture cannot be added to the project.");
  const from = resolve(part.src); if (!from) throw new CodingSessionError("not_found", "That picture is no longer available, so it could not be added. Ask your companion to make it again.");
  const dir = path.join(codingWorkspace(person.id, sessionId), "assets"); mkdirSync(dir, { recursive: true });
  const clean = path.basename(from).replace(/[^\w.-]/g, "_"); const ext = path.extname(clean); const stem = clean.slice(0, clean.length - ext.length);
  let name = clean; for (let n = 2; existsSync(path.join(dir, name)); n++) name = `${stem}-${n}${ext}`; // never overwrite a different file
  copyFileSync(from, path.join(dir, name));
  return { path: `assets/${name}` };
}
