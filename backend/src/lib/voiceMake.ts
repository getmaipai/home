// Making a converted voice from Home: the household's recordings go to the Stack to be cleaned and learned, and the finished
// converter is saved as a household voice. Home keeps no voice-specific logic: the Stack names the steps, Home stores the result.
import type { PersonRow } from "@/db/schema";
import { getStackClient } from "@/lib/stackEngine";
import type { ClonedVoiceInfo } from "@/wire";
import { saveClonedVoice, saveVoiceConversion, deleteClonedVoice } from "@/lib/clonedVoices";
import { mayUseClipVoices } from "@/lib/access";

export type MakeResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 403 | 404 | 502 | 503; error: string };
const MAKE_UNAVAILABLE = "Making a voice needs the Stack, and it is not answering. Try again in a minute.";

/** A call to the Stack's voice-making routes; a Stack that cannot take it answers in plain words. */
export async function stackMake(method: "GET" | "POST" | "DELETE", path: string, body?: FormData | Record<string, unknown>, timeoutMs?: number): Promise<MakeResult<{ status: number; json: unknown; response: Response }>> {
  const client = getStackClient();
  if (!client?.voiceMakeCall) return { ok: false, status: 503, error: "This Stack cannot make voices yet. Update the Stack, then try again." };
  try {
    const response = await client.voiceMakeCall(method, path, body, timeoutMs === undefined ? undefined : { timeoutMs });
    const type = response.headers.get("content-type") ?? "";
    const json = type.includes("json") ? await response.clone().json().catch(() => null) : null;
    return { ok: true, value: { status: response.status, json, response } };
  } catch { return { ok: false, status: 503, error: MAKE_UNAVAILABLE }; }
}

/** The finished converter and reference become one household voice: the reference is the clip, the model and index attach to it. */
export async function finishConvertedVoice(actor: PersonRow, input: { job: string; dataset: string; label: string }): Promise<MakeResult<ClonedVoiceInfo>> {
  if (!mayUseClipVoices(actor)) return { ok: false, status: 403, error: "A guest cannot make a voice. Ask the person who manages Home to add you as a member first." };
  const label = input.label.trim();
  if (!label) return { ok: false, status: 400, error: "label is required" };
  const reference = await stackMake("GET", `/v1/voice/prepare/${encodeURIComponent(input.dataset)}/reference`);
  const model = await stackMake("GET", `/v1/voice/train/${encodeURIComponent(input.job)}/model`);
  const index = await stackMake("GET", `/v1/voice/train/${encodeURIComponent(input.job)}/index`);
  for (const part of [reference, model, index]) {
    if (!part.ok) return part;
    if (part.value.status !== 200) return { ok: false, status: 404, error: "The finished voice was not found on the Stack. Train it again." };
  }
  const saved = saveClonedVoice(actor, label, new Uint8Array(await (reference as { ok: true; value: { response: Response } }).value.response.arrayBuffer()), "audio/wav");
  if (!saved.ok) return saved as MakeResult<never>;
  const attached = saveVoiceConversion(actor, saved.value.id, new Uint8Array(await (model as { ok: true; value: { response: Response } }).value.response.arrayBuffer()), new Uint8Array(await (index as { ok: true; value: { response: Response } }).value.response.arrayBuffer()));
  if (!attached.ok) { deleteClonedVoice(actor, saved.value.id); return attached as MakeResult<never>; }
  return { ok: true, value: { ...saved.value, hasConversion: true } };
}
