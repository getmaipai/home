import { completeViaStackRequest, type LlmMessage } from "@/lib/llm";
import { pictureReader, downscaleForCheck } from "@/lib/pictures/ageCheck";

export type MotionFinding = { code: "walks_backwards" | "feet_glide"; level: "serious"; message: string };
export type MotionCheck = { checked: boolean; findings: MotionFinding[] };

/** A shot whose words say someone or something walks, steps, runs or leaves: only these get the walking question. */
export const WALKING_SHOT = /\b(walk(?:s|ing)?|steps?|stepping|strolls?|runs?|running|approach(?:es)?|leaves?|leaving|crosses?|crossing|heads? (?:to|away|toward)|passes?|passing)\b/i;

let visionForTests: ((images: string[], question: string) => Promise<string>) | null = null;
export function __setMotionVisionForTests(fn: ((images: string[], question: string) => Promise<string>) | null): void { visionForTests = fn; }

const QUESTION = "These 4 frames are in time order, earliest first, from one short clip. Look at the person or animal that moves. Do they travel in the direction they face (forward, never backwards)? Do their feet visibly step with the ground (no gliding or sliding)? Answer JSON {forward:boolean,steps:boolean,problem:string}.";

function parse(text: string): { forward: boolean; steps: boolean; problem: string } | null {
  try {
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    const v = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as Record<string, unknown>;
    if (typeof v.forward !== "boolean" || typeof v.steps !== "boolean") return null;
    return { forward: v.forward, steps: v.steps, problem: typeof v.problem === "string" ? v.problem.slice(0, 200) : "" };
  } catch { return null; }
}

/** One question over four time-ordered frames: does the mover walk forward and step on the ground. An unavailable reader or an unreadable answer is `checked: false`, never a failure. */
export async function checkMotion(frames: Uint8Array[], shotText: string): Promise<MotionCheck> {
  if (frames.length < 4 || !WALKING_SHOT.test(shotText)) return { checked: false, findings: [] };
  try {
    const picks = [0, Math.floor((frames.length - 1) / 3), Math.floor(2 * (frames.length - 1) / 3), frames.length - 1].map((i) => frames[i]!);
    const urls: string[] = [];
    for (const frame of picks) urls.push(`data:image/jpeg;base64,${Buffer.from(await downscaleForCheck(frame)).toString("base64")}`);
    let raw: string;
    if (visionForTests) raw = await visionForTests(urls, QUESTION);
    else {
      const reader = await pictureReader();
      if (!reader) return { checked: false, findings: [] };
      const messages: LlmMessage[] = [{ role: "user", content: QUESTION, images: urls.map((url, i) => ({ id: `motion-${i}`, name: `frame ${i + 1} of 4`, url, reservedTokens: 1024 })) }];
      const result = await completeViaStackRequest(reader, { model: reader, messages, stream: false, temperature: 0, max_tokens: 120, chat_template_kwargs: { enable_thinking: false } }, AbortSignal.timeout(45_000));
      if (!result.ok) return { checked: false, findings: [] };
      const content = (result.data as { choices?: Array<{ message?: { content?: string | null } }> }).choices?.[0]?.message?.content;
      if (typeof content !== "string") return { checked: false, findings: [] };
      raw = content;
    }
    const answer = parse(raw);
    if (!answer) return { checked: false, findings: [] };
    const findings: MotionFinding[] = [];
    if (!answer.forward) findings.push({ code: "walks_backwards", level: "serious", message: answer.problem || "The person seems to walk backwards." });
    if (!answer.steps) findings.push({ code: "feet_glide", level: "serious", message: answer.problem || "The feet seem to glide instead of stepping." });
    return { checked: true, findings };
  } catch { return { checked: false, findings: [] }; }
}
