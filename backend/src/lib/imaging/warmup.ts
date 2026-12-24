import sharp from "sharp";
import { getStackClient, isStackConfigured } from "@/lib/stackEngine";

/** COLD-START-01: the Stack stops its image-tools worker after 120 s idle, and the first person finder after that waits for the worker
 * and its models to load (16 s measured against 4 to 5 s warm). The companion look page asks for one tiny find_people and one one-frame talk-frames call (the image-tools and face workers) on a flat
 * synthetic 64 by 64 picture so the worker is loaded by the time a real picture arrives. No picture or person data goes in. It
 * is fire and forget: it does not use the cutout queue, cache or lock, gives up after 10 s, and a failure is silent. At most one
 * call per 10 minutes for the whole hub. */
export const IMAGE_WARM_MIN_GAP_MS = 10 * 60_000;
export const IMAGE_WARM_TIMEOUT_MS = 10_000;
let lastFiredAt: number | null = null;
export function __resetImageToolsWarmupForTests(): void { lastFiredAt = null; }

async function flatPicture(): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 128, g: 128, b: 128 } } }).png().toBuffer());
}

export async function warmImageTools(at = Date.now()): Promise<"fired" | "skipped"> {
  if (!isStackConfigured()) return "skipped";
  if (lastFiredAt !== null && at - lastFiredAt < IMAGE_WARM_MIN_GAP_MS) return "skipped";
  lastFiredAt = at; // claimed before the call so two page opens at once fire once
  const png = await flatPicture().catch(() => null);
  if (!png) return "fired";
  const client = getStackClient();
  const picture = () => new File([png], "warmup.png", { type: "image/png" });
  const quiet = (run: () => Promise<unknown>) => run().catch(() => undefined); // Silent: a busy or down Stack is the health row's business, and the real picture simply starts cold.
  await Promise.all([
    // The image-tools worker (cutout, people finder).
    quiet(async () => {
      const form = new FormData();
      form.append("image", picture());
      form.append("operation", "find_people");
      form.append("timeout_ms", "2500");
      await client.imageEdit(form, { signal: AbortSignal.timeout(IMAGE_WARM_TIMEOUT_MS) });
    }),
    // The face worker (the early face lookup and head-crop gate): one frame, a face-less picture answers fast.
    quiet(async () => {
      if (!client.talkFrames) return;
      const form = new FormData();
      form.append("image", picture());
      form.append("lip", "0");
      form.append("timeout_ms", String(IMAGE_WARM_TIMEOUT_MS));
      await client.talkFrames(form, { timeoutMs: IMAGE_WARM_TIMEOUT_MS, signal: AbortSignal.timeout(IMAGE_WARM_TIMEOUT_MS) });
    }),
  ]);
  return "fired";
}
