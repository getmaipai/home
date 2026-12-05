import sharp from "sharp";
import { completeViaStackRequest, type LlmMessage } from "@/lib/llm";
import { pictureReader, downscaleForCheck } from "@/lib/pictures/ageCheck";
import { detectFaces, embedFace, faceCosine } from "@/lib/pictures/likeness/faces";

export type MouthFinding = { code: "mouth_distorted" | "face_drift"; level: "serious"; message: string };
export type MouthCheck = { checked: boolean; findings: MouthFinding[] };
export type MouthCastMember = { reference?: Uint8Array | null };
let visionForTests: ((dataUrl: string) => Promise<string>) | null = null;
export function __setMouthVisionForTests(fn: ((dataUrl: string) => Promise<string>) | null): void { visionForTests = fn; }

function parse(text: string): { natural: boolean; problem: string } | null {
  try {
    const start = text.indexOf("{"), end = text.lastIndexOf("}");
    const v = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text) as Record<string, unknown>;
    return typeof v.natural === "boolean" ? { natural: v.natural, problem: typeof v.problem === "string" ? v.problem.slice(0, 200) : "mouth looks distorted" } : null;
  } catch { return null; }
}

async function ask(frames: Uint8Array[]): Promise<Array<{ natural: boolean; problem: string }> | null> {
  try {
    const reader = visionForTests ? "chat" : await pictureReader();
    if (!reader) return null;
    const answers = [];
    for (const frame of frames) {
      const jpeg = await downscaleForCheck(frame);
      const dataUrl = `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
      let raw: string;
      if (visionForTests) raw = await visionForTests(dataUrl);
      else {
        const messages: LlmMessage[] = [{ role: "user", content: "Do the lips and teeth look like a natural human mouth, no merged teeth, no warped lips, no extra teeth? answer JSON {natural:boolean,problem:string}", images: [{ id: "mouth", name: "mouth crop", url: dataUrl, reservedTokens: 1024 }] }];
        const result = await completeViaStackRequest(reader, { model: reader, messages, stream: false, temperature: 0, max_tokens: 120, chat_template_kwargs: { enable_thinking: false } }, AbortSignal.timeout(30_000));
        if (!result.ok) return null;
        const content = (result.data as { choices?: Array<{ message?: { content?: string | null } }> }).choices?.[0]?.message?.content;
        if (typeof content !== "string") return null;
        raw = content;
      }
      const parsed = parse(raw); if (!parsed) return null;
      answers.push(parsed);
    }
    return answers;
  } catch { return null; }
}

export async function checkMouth(frames: Uint8Array[], cast: MouthCastMember[] = []): Promise<MouthCheck> {
  if (frames.length < 4) return { checked: false, findings: [] };
  const picks = [0, Math.floor((frames.length - 1) / 3), Math.floor(2 * (frames.length - 1) / 3), frames.length - 1].map((i) => frames[i]!);
  const crops: Uint8Array[] = [];
  try {
    for (const frame of picks) {
      const png = new Uint8Array(await sharp(Buffer.from(frame)).png().toBuffer());
      const detected = await detectFaces(png);
      if (!detected.ok || !detected.value.length) return { checked: false, findings: [] };
      const face = [...detected.value].sort((a,b) => b.bbox[2]*b.bbox[3]-a.bbox[2]*a.bbox[3])[0]!;
      const meta = await sharp(Buffer.from(png)).metadata();
      const x = Math.round(face.bbox[0]), y = Math.round(face.bbox[1]), w = Math.round(face.bbox[2]), h = Math.round(face.bbox[3]);
      const left = Math.max(0, x), top = Math.max(0, y), width = Math.min(meta.width! - left, Math.max(1,w)), height = Math.min(meta.height! - top, Math.max(1,h));
      crops.push(new Uint8Array(await sharp(Buffer.from(png)).extract({ left, top, width, height }).jpeg().toBuffer()));
    }
  } catch { return { checked: false, findings: [] }; }
  const answers = await ask(crops);
  if (!answers) return { checked: false, findings: [] };
  const findings: MouthFinding[] = [];
  const unnatural = answers.filter((answer) => !answer.natural);
  if (unnatural.length > 1) findings.push({ code: "mouth_distorted", level: "serious", message: unnatural[0]!.problem || "The mouth looks distorted." });
  // Compare the largest cast reference face with the clip's middle face when one is supplied.
  const reference = cast.find((member) => member.reference)?.reference;
  if (reference) {
    try {
      const clipPng = new Uint8Array(await sharp(Buffer.from(frames[Math.floor(frames.length / 2)]!)).png().toBuffer());
      const refPng = new Uint8Array(await sharp(Buffer.from(reference)).png().toBuffer());
      const main = async (bytes: Uint8Array) => { const f = await detectFaces(bytes); if (!f.ok || !f.value.length) return null; const best = [...f.value].sort((a,b)=>b.bbox[2]*b.bbox[3]-a.bbox[2]*a.bbox[3])[0]!; const e = await embedFace(bytes,best); return e.ok ? e.value : null; };
      const [a,b] = await Promise.all([main(refPng), main(clipPng)]);
      if (a && b && faceCosine(a,b) < 0.35) findings.push({ code: "face_drift", level: "serious", message: "The face does not match the cast reference." });
    } catch { /* identity helper/model unavailable: skip */ }
  }
  return { checked: true, findings };
}
