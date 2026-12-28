// R14: files attached to a message. The upload route already puts a file inside the session's own workspace (uploads folder, size cap, credential scan).
// This turns the named uploads into a plain reference block on the message, so the agent's prompt names each file. A picture goes to the agent only when the
// Stack says the coding model reads pictures; otherwise the send is refused up front, nothing is dropped quietly.
import { promises as fs } from "node:fs";
import path from "node:path";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { sharedStackRoles } from "@/lib/roleHealth";
import { isStackConfigured } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";

export const MAX_ATTACHMENTS = 10;
const IMAGE_TYPES = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const NAME = /^uploads\/[A-Za-z0-9._ -]{1,100}$/;

let forTests: boolean | null = null;
/** Test seam: whether the Stack says the coding model reads pictures, without a Stack. */
export function __setCodingImageInputForTests(value: boolean | null): void { forTests = value; }

/** The Stack's coding row says the running coding model reads pictures. Any failure to read it is "no". Never a model name. */
export async function codingModelReadsPictures(): Promise<boolean> {
  if (forTests !== null) return forTests;
  if (!isStackConfigured()) return false;
  try {
    const { roles } = await sharedStackRoles();
    return roles.find((role) => role.id === "coding")?.model?.imageInput === true;
  } catch { return false; }
}

const extOf = (name: string): string => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");

/** The message with a reference block for each attachment, or the message unchanged when none came. Throws a plain refusal (what went wrong, what to do) before anything is queued or started. */
export async function withLocalAttachments(person: PersonRow, sessionId: string, text: string, attachments: string[] | undefined): Promise<string> {
  if (!attachments || attachments.length === 0) return text;
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (attachments.length > MAX_ATTACHMENTS) throw new CodingSessionError("bad_input", `A message can carry ${MAX_ATTACHMENTS} files at most. Remove some and send again.`);
  const root = await fs.realpath(codingWorkspace(person.id, sessionId)).catch(() => null);
  const seen: string[] = [];
  let pictures = false;
  for (const raw of attachments) {
    if (!NAME.test(raw) || raw.includes("..")) throw new CodingSessionError("bad_input", "One attached file is not in this session's uploads. Add it again with the paperclip, then send.");
    const full = root ? path.join(root, raw) : null;
    const info = full ? await fs.lstat(full).catch(() => null) : null;
    const real = full && info?.isFile() ? await fs.realpath(full).catch(() => null) : null;
    if (!root || !real || path.dirname(path.dirname(real)) !== root) throw new CodingSessionError("bad_input", `${path.basename(raw)} is not in this session any more. Add it again, then send.`);
    const ext = extOf(raw);
    if (IMAGE_TYPES.has(ext)) pictures = true;
    else if (ext === "pdf") throw new CodingSessionError("bad_input", `${path.basename(raw)} is a PDF, which the coding agent cannot read yet. Attach a text file, or paste the part you need into your message.`);
    if (!seen.includes(raw)) seen.push(raw);
  }
  if (pictures && !(await codingModelReadsPictures())) {
    throw new CodingSessionError("bad_input", "The coding agent cannot look at pictures on this home, so nothing was sent. Describe the picture in your message, or attach a text file instead.");
  }
  return `${text}\n\nAttached files (open them from the workspace):\n${seen.map((p) => `- ${p}`).join("\n")}`;
}
