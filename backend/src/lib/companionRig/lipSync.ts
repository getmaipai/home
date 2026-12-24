// COMP-23: the slot for real lip sync on a photo of a person. Home holds only this interface; a real model lives in a Stack pack and is registered here
// when one exists. With no provider registered the Talking stage of a photo human reports "not available yet" and the gentle nod stays.
import type { Affine } from "./instantPackFormat";

export interface LipSyncInput {
  /** The 480x480 rest picture (PNG with alpha). */
  rest: Buffer;
  /** The idle loop's length, so the clip can match it. */
  frames: number; fps: number;
  signal?: AbortSignal;
  /** Tell the screen how far along the work is (0 to 100). */
  onProgress(percent: number): void;
}
/** A finished speaking clip in the pack's stacked-alpha H.264 form, with its head track. It replaces the speak state's clip. */
export interface LipSyncClip { mp4: Uint8Array; transforms: Affine[]; frames: number }
export interface LipSyncProvider {
  id: string;
  /** True when the model behind it is installed and ready to run. */
  available(): Promise<boolean> | boolean;
  makeSpeakClip(input: LipSyncInput): Promise<LipSyncClip>;
}

let provider: LipSyncProvider | null = null;
export const lipSyncProvider = (): LipSyncProvider | null => provider;
/** A Stack-pack adapter registers itself here; tests register a fake. Null removes it. */
export function registerLipSyncProvider(next: LipSyncProvider | null): void { provider = next; }
