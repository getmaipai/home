// The Stack half of the voice separation route tests: fake separate, speaker embedding and transcribe that record what audio they were
// given, told apart by its level. Nothing real is called.
import { StackError } from "@/lib/stack/errors";
import { __setComponentsFetchForTests } from "@/lib/stackComponents";
import { __resetInstallAskForTests } from "@/lib/voiceSeparateInstallAsk";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { decodeWav, encodeWav } from "@/lib/sttSession";

const RATE = 16000;
/** The level of the waker's stream and of the other stream in a fake separation reply. */
export const WAKER_STREAM = 0.31;
const OTHER_STREAM = 0.2;

function stream(level: number): string {
  const out = new Float32Array(RATE);
  for (let i = 0; i < out.length; i++) out[i] = level * Math.sin((2 * Math.PI * 220 * i) / RATE);
  return Buffer.from(encodeWav(out, RATE)).toString("base64");
}
/** The loudest sample, to two places: which line or stream a WAV holds. */
const levelOf = (bytes: Uint8Array) => Math.round(decodeWav(bytes).samples.reduce((max, s) => Math.max(max, Math.abs(s)), 0) * 100) / 100;

export type SeparationFake = { installed: string[]; separated: number[]; checked: number[]; embedded: number[]; references: number[][][] };

export function fakeStack(options: {
  clean: string; scores?: [number, number]; silentOther?: boolean; delaysMs?: number[]; words?: (level: number) => string;
  /** The voice print of a line, by its audio level. */ voice?: (level: number) => number[];
  /** Scores of one call, over `scores`. */ scoresByCall?: Array<[number, number]>;
  /** How much of the clip the matching stream holds. */ wakerShare?: number;
  /** The smaller stream's share in the one-voice check of a line, by its audio level. */ mix?: (level: number) => number;
  /** The one-voice check fails, never answers, or finds the part not installed. */ check?: "fails" | "hangs" | "missing";
  /** The call for a line's words finds the part not installed. */ wordsMissing?: boolean;
  /** The transcriber never answers for a separated stream. */ hang?: boolean;
  /** What the Stack's component list says of the separation part. */ partState?: "installed" | "notInstalled";
  /** Runs while a one-voice check is in flight. */ onCheck?: () => void;
}): SeparationFake {
  const seen: SeparationFake = { installed: [], separated: [], checked: [], embedded: [], references: [] };
  const missing = () => new StackError("unexpected", "not installed", { status: 503, body: JSON.stringify({ error: "Voice separation is not installed.", code: "not_installed" }) });
  __resetInstallAskForTests();
  __setComponentsFetchForTests((async () => Response.json({ components: [{ id: "mossformer2-ss-16k", state: options.partState ?? "installed" }] })) as unknown as typeof fetch);
  __setStackClientForTests({
    installPart: async (id: string) => { seen.installed.push(id); },
    speakerEmbedding: async (form: FormData) => {
      const level = levelOf(new Uint8Array(await (form.get("file") as File).arrayBuffer()));
      seen.embedded.push(level);
      const embedding = options.voice?.(level) ?? [1, 0, 0, 0];
      // A full-size print is the real model's, so the enrolled-voice verdict reads it.
      return { data: { model_id: embedding.length === 192 ? "nemo-titanet-small-v1" : "fake", dim: embedding.length, embedding } };
    },
    transcribe: async (form: FormData) => {
      const level = levelOf(new Uint8Array(await (form.get("file") as File).arrayBuffer()));
      if (options.hang) await new Promise(() => undefined);
      return { data: { text: options.words?.(level) ?? options.clean } };
    },
    audioSeparate: async (body: { audio_base64: string; reference_embeddings?: number[][] }) => {
      const level = levelOf(new Uint8Array(Buffer.from(body.audio_base64, "base64")));
      if (!body.reference_embeddings) {
        // The one-voice check of an accepted line, before it may join the waker sample.
        seen.checked.push(level);
        options.onCheck?.();
        if (options.check === "fails") throw new Error("503");
        if (options.check === "missing") throw missing();
        if (options.check === "hangs") await new Promise(() => undefined);
        const small = options.mix?.(level) ?? 0.002;
        return { data: { model_id: "fake", sample_rate: RATE, ms: 5, streams: [
          { audio_base64: stream(WAKER_STREAM), score: null, share: 1 - small },
          { audio_base64: stream(OTHER_STREAM), score: null, share: small },
        ] } };
      }
      const call = seen.separated.push(level) - 1;
      if (options.wordsMissing) throw missing();
      seen.references.push(body.reference_embeddings);
      const share = options.wakerShare ?? 0.6;
      const [first, second] = options.scoresByCall?.[call] ?? options.scores ?? [0.8137, 0.1093];
      await new Promise((resolve) => setTimeout(resolve, options.delaysMs?.[call] ?? 0));
      // Each call's waker stream carries its own level, a hundredth apart, so a test can give each line its own words.
      return { data: { model_id: "fake", sample_rate: RATE, ms: 5, streams: [
        { audio_base64: stream(WAKER_STREAM + call / 100), score: first, share },
        { audio_base64: stream(options.silentOther ? 0.0001 : OTHER_STREAM), score: second, share: 1 - share },
      ] } };
    },
  } as never);
  return seen;
}
