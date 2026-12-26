// P3-FO-16-EXPORT: a Code session the person saves as a Markdown file themself (nothing is published or linked). Built from the owner's own stored transcript,
// so a session is exported only by its owner and only while Code admits them. Every string passes through the one credential redaction (lib/codingRedact.ts),
// workspace paths on the hub are rewritten to paths inside the project, and a computer name, a host or a person's id is never written. Tool output is left out
// (it is the part most likely to hold paths and secrets); the command or file line, its result and its exit code stay.
import path from "node:path";
import { sqlite } from "@/db";
import { codingTranscriptAdultBand } from "@/lib/codingTranscriptAccess";
import { codingWorkspace, codingWorkspaceRoot } from "@/lib/codingShare";
import { redactCredentials } from "@/lib/codingRedact";
import { codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { listCodingMessages, type CodingMessageWire, type CodingPart } from "@/lib/codingTranscript";
import { exportFilename } from "@/lib/conversationExport";
import type { PersonRow } from "@/types";

export const CODING_EXPORT_MAX_BYTES = 5 * 1024 * 1024;
export type CodingExport =
  | { ok: true; filename: string; contentType: string; body: string }
  | { ok: false; status: 403 | 404 | 413; error: string };

const NOT_FOUND = "That session was not found. It may have been deleted.";
const TOO_LARGE = { ok: false as const, status: 413 as const, error: "This session is too large to export (over 5 MB). Start a new session for the next piece of work, or delete the oldest messages, then export again." };
const fence = (text: string): string => { const marks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${marks}\n${text}\n${marks}`; };

/** The text with the hub's workspace folders for this session rewritten to the project's own relative paths. */
function scrubPaths(text: string, personId: string, sessionId: string): string {
  const work = codingWorkspace(personId, sessionId);
  const sessionDir = path.dirname(work);
  const root = codingWorkspaceRoot();
  const project = text
    .split(`${work}/`).join("").split(work).join(".")
    .split(`${sessionDir}/`).join("").split(sessionDir).join(".")
    .split(`${root}/`).join("").split(root).join(".");
  // Then the home folders of the account that runs the hub or a paired computer: the account name is not part of the person's work.
  return project.replace(/\/(?:Users|home)\/[^/\s"'`)\]]+/g, "~");
}

function partBlocks(part: CodingPart): string[] {
  switch (part.type) {
    case "text": case "notice": return [part.type === "notice" ? `Note: ${part.text}` : part.text];
    case "plan": return [part.items.map((i) => `- [${i.done ? "x" : " "}] ${i.text}`).join("\n")];
    case "tool": {
      const label = part.status === "failed" ? "Failed" : part.status === "running" ? "Running" : "Ran";
      return [fence(`${label}: ${part.summary}${part.exit_code !== undefined ? ` (exit ${part.exit_code})` : ""}`)];
    }
    case "approval": return [`Approval to ${part.effect.replace(/_/g, " ")}: ${part.status}${part.detail ? ` (${part.detail})` : ""}`];
    case "question": return [`Question: ${part.question} ${part.answered !== undefined ? `Answer: ${part.answered}` : "(not answered yet)"}`];
    case "review": return [`Review requested: ${part.summary}${part.done ? " (reviewed)" : ""}`];
    case "stopped": return [`Stopped: ${part.reason}`];
    case "changes": return [`Changed files: ${part.files.map((f) => f.path).join(", ")}`];
    default: return [];
  }
}

function speakerOf(message: CodingMessageWire, part: CodingPart, personName: string): string {
  if (message.role === "user") return personName;
  return part.type === "text" && part.author?.kind === "companion" ? "Companion" : "Agent";
}

export function renderCodingExport(opts: { title: string; startedAt: string; personName: string; sessionId: string; personId: string; messages: CodingMessageWire[] }): string {
  const lines: string[] = [`# ${opts.title}`, "", `Started ${opts.startedAt}`, ""];
  for (const message of opts.messages) {
    if (message.role === "system") continue;
    let named = false;
    for (const part of message.parts) {
      const blocks = partBlocks(part).filter((b) => b.trim().length > 0);
      if (blocks.length === 0) continue;
      const label = part.type === "text" ? speakerOf(message, part, opts.personName) : null;
      if (label) { lines.push(`**${label}:** ${blocks[0]}`, ""); named = true; continue; }
      if (!named) { lines.push(`**${message.role === "user" ? opts.personName : "Agent"}:**`, ""); named = true; }
      lines.push(...blocks.flatMap((b) => [b, ""]));
    }
    lines.push(`*${message.created_at}*`, "");
  }
  const text = `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;
  return redactCredentials(scrubPaths(text, opts.personId, opts.sessionId)).text;
}

export function exportCodingSession(person: PersonRow, sessionId: string): CodingExport {
  // The same answer as an unknown id for anyone below the adult band (one definition: codingTranscriptAccess.ts); coding off or paused keeps the household's copy for an adult.
  if (!codingTranscriptAdultBand(person)) return { ok: false, status: 404, error: NOT_FOUND };
  const refusal = codingSessionRefusal(person);
  if (refusal) return { ok: false, status: 403, error: refusal };
  const row = getSessionRow(person.id, sessionId); // own, live sessions only: another person's id and an unknown one answer alike
  if (!row) return { ok: false, status: 404, error: NOT_FOUND };
  // Size is summed in the database before any message is loaded or rendered.
  const stored = sqlite.query("SELECT COALESCE(SUM(LENGTH(parts)), 0) AS n FROM coding_messages WHERE session_id = ? AND person_id = ?").get(sessionId, person.id) as { n: number };
  if (stored.n > CODING_EXPORT_MAX_BYTES) return TOO_LARGE;
  const body = renderCodingExport({ title: row.title.trim() || "Code session", startedAt: row.createdAt, personName: person.displayName, sessionId, personId: person.id, messages: listCodingMessages(person.id, sessionId) });
  if (Buffer.byteLength(body, "utf8") > CODING_EXPORT_MAX_BYTES) return TOO_LARGE;
  return { ok: true, filename: exportFilename(row.title, row.createdAt, "md"), contentType: "text/markdown; charset=utf-8", body };
}
