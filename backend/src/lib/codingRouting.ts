// P2-T9 (decisions 19, 20, 22): how a message in a coding chat is routed, the one way companion words reach an agent, and how a companion's picture
// reaches the project. See lib/codingBoundary.ts for the boundary itself (companion words never ride along in an agent's request).
//  - routeMessage: answer (the companion replies), task (a helper job) or code (start or steer the coding session). Code needs an adult whose Coding
//    access is on, and a project; a child or teen is only ever answer or task, forced or not (decision 20).
//  - appendCompanionAnswer: a companion reply is its own marked message in the thread. It never starts, queues behind, or cancels the agent's turn.
//  - sendToAgent: the person's explicit "Send to agent" on one companion answer: that text, labeled, goes as the person's message (queued if the agent is busy).
//  - addMediaToProject: copies one shared picture into the session's workspace, only when the person presses Add to project.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isOutsideAgentAudience, isTeenRole } from "@/lib/audience";
import { repoRoot } from "@/lib/paths";
import { readableItem } from "@/lib/media/access";
import { serveItemArtwork, serveItemBytes } from "@/lib/media/serve";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { appendCodingMessage, listCodingMessagesByIds } from "@/lib/codingTranscript";
import { isCompanionPart } from "@/lib/codingBoundary";
import { sendMessage } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";
import { makeDir } from "@/lib/classFolders";

export type Route = "answer" | "task" | "code";

/** A companion's words and pictures reach a coding session when the person's Coding access is on now. An adult may send into any session of theirs; a teen
 * an admin granted coding may send into their own LOCAL session only (Jesse, 2026-12-26: "we permission and that's all we care about"). Children, guests
 * and every outside agent stay refused. A session with no stored worker is the local coder. */
function requireCompanionToCodeAllowed(person: PersonRow, sessionId: string): void {
  const refusal = codingSessionRefusal(person); if (refusal) throw new CodingSessionError("not_allowed", refusal);
  if (isOutsideAgentAudience(person)) return;
  const session = getSessionRow(person.id, sessionId);
  if (!isTeenRole(person.role) || !session || (session.worker ?? "local") !== "local") throw new CodingSessionError("not_allowed", "Only adults can send a companion's answer or picture to an outside coding agent. Ask an adult in your home.");
}

/** The label the agent sees in front of a text the person chose to send from the companion. One definition, used by the server and the tests. */
export const SEND_TO_AGENT_LABEL = "Sent by the person from their companion's answer:";

/** True only for an adult whose Coding access is on now, with a project attached. Everyone else is answer or task. */
export function mayRouteToCode(person: PersonRow, hasProject: boolean): boolean {
  return hasProject && isOutsideAgentAudience(person) && codingSessionRefusal(person) === null;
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
  requireCompanionToCodeAllowed(person, sessionId);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const text = answer.text.trim(); if (!text) throw new CodingSessionError("bad_input", "The companion's answer was empty.");
  const { id, seq } = appendCodingMessage({ sessionId, personId: person.id, role: "agent", parts: [{ type: "text", text, author: { kind: "companion", id: answer.companionId } }] });
  return { id, seq };
}

/** "Send to agent" on one companion answer: exactly that message's text (or one text part of it), labeled, as the person's message. The server reads the text from the thread, never from the client. */
export function sendToAgent(person: PersonRow, sessionId: string, choice: { message_id: string; part_index?: number }): ReturnType<typeof sendMessage> {
  requireCompanionToCodeAllowed(person, sessionId);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const message = listCodingMessagesByIds(person.id, sessionId, [choice.message_id])[0];
  if (!message) throw new CodingSessionError("not_found", "That message was not found in this session.");
  const parts = message.parts.map((part, index) => ({ part, index })).filter(({ part, index }) => isCompanionPart(part) && part.type === "text" && (choice.part_index === undefined || choice.part_index === index));
  const text = parts.map(({ part }) => (part.type === "text" ? part.text : "")).join("\n\n").trim();
  if (!text) throw new CodingSessionError("bad_input", "Only a companion's answer can be sent to the agent. Choose one of your companion's replies.");
  return sendMessage(person, sessionId, `${SEND_TO_AGENT_LABEL}\n${text}`);
}

/** The picture's bytes and a file name, or null. `src` is what a companion part carries: a library item (`/api/media/items/<id>/content` or `/artwork`, read through the library's own gate and server) or the app's bundled art (`/chat-art/<name>`). Nothing else resolves. */
const MAX_ADD_BYTES = 100 * 1024 * 1024;
export type SharedMedia = { bytes: Uint8Array; name: string };
const EXT: Record<string, string> = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif", "image/svg+xml": ".svg", "video/mp4": ".mp4", "video/webm": ".webm" };
const ART_NAME = /^[\w.-]+\.(webp|png|jpe?g|gif|svg)$/i;
export async function readSharedMedia(person: PersonRow, src: string): Promise<SharedMedia | null> {
  const art = /^\/chat-art\/([^/]+)$/.exec(src);
  if (art && ART_NAME.test(art[1]!) && art[1] !== "." && art[1] !== "..") {
    const file = path.join(repoRoot, "frontend", "public", "chat-art", art[1]!);
    return existsSync(file) && statSync(file).isFile() ? { bytes: new Uint8Array(readFileSync(file)), name: art[1]! } : null;
  }
  const item = /^\/api\/media\/items\/([\w-]{1,64})\/(content|artwork)$/.exec(src);
  if (!item) return null;
  const row = readableItem(person, item[1]!); if (!row) return null;
  const served = item[2] === "content" ? await serveItemBytes(person, row, undefined) : await serveItemArtwork(person, row);
  if (!(served instanceof Response) || !served.ok) return null;
  if (Number(served.headers.get("content-length") ?? 0) > MAX_ADD_BYTES) throw new CodingSessionError("bad_input", "That file is too large to add to the project (the limit is 100 MB).");
  const type = (served.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const stem = (row.title ?? row.id).replace(/[^\w-]+/g, "_").slice(0, 60) || row.id;
  return { bytes: new Uint8Array(await served.arrayBuffer()), name: `${stem}${EXT[type] ?? ""}` };
}

/** "Add to project": copies one companion picture into the session's workspace under assets/. Only this action puts media there. Returns the project-relative path. */
export async function addMediaToProject(person: PersonRow, sessionId: string, choice: { message_id: string; part_index: number }, read: (person: PersonRow, src: string) => Promise<SharedMedia | null> = readSharedMedia): Promise<{ path: string }> {
  requireCompanionToCodeAllowed(person, sessionId);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const part = listCodingMessagesByIds(person.id, sessionId, [choice.message_id])[0]?.parts[choice.part_index];
  if (!part || part.type !== "image" || part.action !== "add_to_project") throw new CodingSessionError("bad_input", "That picture cannot be added to the project.");
  const media = await read(person, part.src); if (!media) throw new CodingSessionError("not_found", "That picture is no longer available, so it could not be added. Ask your companion to make it again.");
  const dir = path.join(codingWorkspace(person.id, sessionId), "assets"); makeDir(dir, { recursive: true });
  const clean = path.basename(media.name).replace(/[^\w.-]/g, "_"); const ext = path.extname(clean); const stem = clean.slice(0, clean.length - ext.length);
  let name = clean;
  for (let n = 2; ; n++) { // never overwrite a different file: "wx" fails if the name is taken, even by a racing request
    try { writeFileSync(path.join(dir, name), media.bytes, { flag: "wx" }); break; } catch (e) { if ((e as { code?: string }).code !== "EEXIST") throw e; name = `${stem}-${n}${ext}`; }
  }
  return { path: `assets/${name}` };
}
