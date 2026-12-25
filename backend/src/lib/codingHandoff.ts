// CODE-ATTACH-01 (handoff copy): "Continue on your computer". The person takes a redacted transcript and the committed patch of the session's work branch and carries on in
// their own OpenCode with their own coding key. Nothing syncs back, and the sandbox is never exposed. Gated like every Code call, and only the person's own session.
import { CodingSessionError, codingSessionRefusal, getSessionRow, waitingReason } from "@/lib/codingSessions";
import { codingWorkspace } from "@/lib/codingShare";
import type { CodingPart } from "@/lib/codingTranscript";
import { readCodingMessagesFromParts } from "@/lib/codingReadFromParts";
import { redactCredentials, redactDeep } from "@/lib/codingRedact";
import { committedPatch, GitHostError } from "@/lib/gitHost";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

export interface Handoff { transcript: string; patch: string; left_out: string[]; /** CODE-09: where the session stands, in plain words (also the top of the transcript). */ summary: string }

const STANDS: Record<string, string> = {
  queued: "The agent has not started yet; the session is queued.",
  starting: "The agent is getting ready to start.",
  working: "The agent is working on it right now.",
  idle: "The agent finished its last turn and is waiting for your next message.",
  paused: "The session is paused. Resume it to carry on.",
  done: "The session is finished.",
  failed: "The last turn stopped with an error. Send a message to try again.",
  blocked: "The session stopped after repeated failing test cycles and needs a person to look.",
  archived: "The session is archived.",
};
const oneLine = (text: string, max: number): string => { const flat = redactCredentials(text.replace(/\s+/g, " ").trim()).text; return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}...` : flat; };
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The plain-words account of where a session stands, from the session's own record and its last two messages. Counts and the person's own words only. */
function whereItStands(row: NonNullable<ReturnType<typeof getSessionRow>>, messages: { role: string; parts: CodingPart[] }[]): string {
  const lines: string[] = [];
  const waiting = row.state === "needs_you" ? waitingReason(row) : null;
  lines.push(row.state === "needs_you" ? `The agent is waiting for you${waiting ? `: ${oneLine(waiting, 200)}` : " (a question or an approval)"}. Nothing carries on until that is answered.` : STANDS[row.state] ?? "The session has no state to report.");
  const c = row.changes;
  lines.push(c.files > 0 ? `${plural(c.files, "file", "files")} changed (${c.additions} added, ${c.deletions} removed).` : "No files have changed yet.");
  lines.push(row.tests ? `Tests ${row.tests.exit === 0 ? "passed" : "failed"}: ${oneLine(row.tests.summary, 160)}.` : "No tests have run yet.");
  const text = (m: { parts: CodingPart[] }): string => m.parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join(" ");
  const last = (role: string): string => { for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === role) { const t = text(messages[i]!); if (t) return t; } return ""; };
  const asked = last("user"), said = last("agent");
  if (asked) lines.push(`You last asked: ${oneLine(asked, 200)}`);
  if (said) lines.push(`The agent last said: ${oneLine(said, 300)}`);
  lines.push("Work that was not committed is not in this copy.");
  return lines.join("\n");
}

/** A file's section after redaction, or null when the credential sits on a line the person's copy must match (a header, an unchanged or a removed line). */
function redactSection(text: string): string | null {
  const clean = redactCredentials(text);
  if (clean.found === 0) return text;
  const before = text.split("\n"); const after = clean.text.split("\n");
  const added = (line: string): boolean => line.startsWith("+") && !line.startsWith("+++ ");
  return before.length === after.length && before.every((line, i) => line === after[i] || (added(line) && added(after[i]!))) ? clean.text : null;
}

const fence = (text: string): string => { const marks = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1))); return `${marks}\n${text}\n${marks}`; };

function partText(part: CodingPart): string | null {
  switch (part.type) {
    case "text": return part.text;
    case "notice": return `Note: ${part.text}`;
    case "plan": return part.items.map((i) => `- [${i.done ? "x" : " "}] ${i.text}`).join("\n");
    case "tool": return `${part.tool} (${part.status}): ${part.summary}${part.output ? `\n${fence(part.output)}` : ""}`;
    case "question": return `Question: ${part.question}${part.answered ? `\nAnswer: ${part.answered}` : ""}`;
    case "changes": return `Changed files: ${part.files.map((f) => f.path).join(", ")}`;
    default: return null;
  }
}

export async function sessionHandoff(person: PersonRow, sessionId: string): Promise<Handoff> {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  const row = getSessionRow(person.id, sessionId);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const repo = row.repo as { base_branch?: string; work_branch?: string };

  let work: Awaited<ReturnType<typeof committedPatch>> = null;
  let problem: string | null = null;
  if (repo.base_branch && repo.work_branch) {
    try { work = await committedPatch({ workspace: codingWorkspace(person.id, sessionId), branch: repo.work_branch, baseBranch: repo.base_branch }); } catch (e) {
      if (!(e instanceof GitHostError)) throw e;
      problem = e.message;
    }
  }
  const kept: string[] = []; const leftOut = [...(work?.skipped ?? [])];
  for (const section of work?.sections ?? []) {
    const clean = redactSection(section.text);
    if (clean === null) leftOut.push(section.path); else kept.push(clean);
  }
  const patch = kept.join("");
  const left_out = leftOut.map((name) => redactCredentials(name).text).sort();

  const messages = redactDeep(readCodingMessagesFromParts(sessionId, person)).value;
  const summary = whereItStands(row, messages);
  const lines = [`# ${row.title}`, "", "A copy of a Code session from Home. Nothing you do with it goes back to Home. Passwords and keys that Home recognized are removed.", "", "## Where it stands", "", summary, ""];
  if (patch) lines.push("## Apply the committed changes", "", `In your copy of the project, at commit ${work!.baseCommit}:`, "", fence(`git apply maipai-${sessionId}.patch`), "");
  else lines.push("## Changes", "", problem ?? "There are no committed changes to download. Work that was not committed is not included.", "");
  if (left_out.length > 0) lines.push("Left out of the patch (not text, or a key sits on a line the patch needs):", "", ...left_out.map((name) => `- ${name}`), "");
  lines.push("## Transcript", "");
  for (const message of messages) {
    const body = message.parts.map(partText).filter((t): t is string => Boolean(t));
    if (body.length > 0) lines.push(`### ${message.role === "user" ? "You" : message.role === "agent" ? "Agent" : "Home"}`, "", body.join("\n\n"), "");
  }
  appendLogLine(`coding handoff session=${sessionId} person=${person.id}`);
  return { transcript: redactCredentials(lines.join("\n")).text, patch, left_out, summary };
}
