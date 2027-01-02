// SHARE-AUDIO-01: one reply as one audio file: the sentences read aloud plays, fetched in order and joined.
import { splitSentences } from "@/lib/readAloudQueue";
import { sentencePlayer } from "@/lib/readAloudPlayer";

const ascii = (view: DataView, at: number) => String.fromCharCode(...Array.from({ length: 4 }, (_, i) => view.getUint8(at + i)));

/** The `fmt ` body and the sample bytes of one WAV. A streamed header can overstate the data size, so it is cut to what arrived. */
function readWav(buffer: ArrayBuffer): { format: Uint8Array; data: Uint8Array } {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || ascii(view, 0) !== "RIFF" || ascii(view, 8) !== "WAVE") throw new Error("not a WAV");
  let format: Uint8Array | undefined;
  for (let at = 12; at + 8 <= buffer.byteLength;) {
    const id = ascii(view, at);
    const declared = view.getUint32(at + 4, true);
    const size = Math.min(declared, buffer.byteLength - at - 8);
    if (id === "fmt ") format = new Uint8Array(buffer, at + 8, size);
    // A streaming engine may leave the data size at 0: everything after the header is sound.
    if (id === "data" && format) return { format, data: new Uint8Array(buffer, at + 8, declared === 0 ? buffer.byteLength - at - 8 : size) };
    at += 8 + size + (size % 2);
  }
  throw new Error("WAV without sound");
}

export async function joinWav(clips: readonly Blob[]): Promise<Blob> {
  const parts = (await Promise.all(clips.map((clip) => clip.arrayBuffer()))).map(readWav);
  const format = parts[0]?.format;
  if (!format) throw new Error("no clips");
  if (parts.some((part) => part.format.join() !== format.join())) throw new Error("clips differ in format");
  const length = parts.reduce((sum, part) => sum + part.data.byteLength, 0);
  const header = new Uint8Array(28 + format.byteLength);
  const view = new DataView(header.buffer);
  const word = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, "RIFF");
  view.setUint32(4, header.byteLength - 8 + length, true);
  word(8, "WAVE");
  word(12, "fmt ");
  view.setUint32(16, format.byteLength, true);
  header.set(format, 20);
  word(20 + format.byteLength, "data");
  view.setUint32(24 + format.byteLength, length, true);
  return new Blob([header, ...parts.map((part) => part.data.slice())], { type: "audio/wav" });
}

/** Every sentence of the reply, one request at a time so a long reply does not crowd the speech engine. */
export async function makeReplyAudio(text: string, signal: AbortSignal): Promise<Blob> {
  const clips: Blob[] = [];
  for (const sentence of splitSentences(text)) {
    signal.throwIfAborted();
    clips.push(await sentencePlayer.load!(sentence, signal));
  }
  return joinWav(clips);
}
