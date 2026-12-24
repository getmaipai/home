// CODE-ATTACH-01 (handoff copy): "Continue on your computer". The person takes a redacted transcript and the committed patch of the session's work branch and carries on in
// their own OpenCode with their own coding key. Nothing syncs back, and the sandbox is never exposed. Gated like every Code call, and only the person's own session.
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { codingWorkspace } from "@/lib/codingShare";
import type { CodingPart } from "@/lib/codingTranscript";
import { readCodingMessagesFromParts } from "@/lib/codingReadFromParts";
import { redactCredentials, redactDeep } from "@/lib/codingRedact";
import { committedPatch, GitHostError } from "@/lib/gitHost";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

export interface Handoff { transcript: string; patch: string; left_out: string[] }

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

  const lines = [`# ${row.title}`, "", "A copy of a Code session from Home. Nothing you do with it goes back to Home. Passwords and keys that Home recognized are removed.", ""];
  if (patch) lines.push("## Apply the committed changes", "", `In your copy of the project, at commit ${work!.baseCommit}:`, "", fence(`git apply maipai-${sessionId}.patch`), "");
  else lines.push("## Changes", "", problem ?? "There are no committed changes to download. Work that was not committed is not included.", "");
  if (left_out.length > 0) lines.push("Left out of the patch (not text, or a key sits on a line the patch needs):", "", ...left_out.map((name) => `- ${name}`), "");
  lines.push("## Transcript", "");
  for (const message of redactDeep(readCodingMessagesFromParts(sessionId, person)).value) {
    const body = message.parts.map(partText).filter((t): t is string => Boolean(t));
    if (body.length > 0) lines.push(`### ${message.role === "user" ? "You" : message.role === "agent" ? "Agent" : "Home"}`, "", body.join("\n\n"), "");
  }
  appendLogLine(`coding handoff session=${sessionId} person=${person.id}`);
  return { transcript: redactCredentials(lines.join("\n")).text, patch, left_out };
}
