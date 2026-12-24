import { drawMouthSet, type DrawnLetter } from "@/lib/companionProceduralMouths";
import { openedShapes } from "./openMouth";
import type { Rig } from "./types";

export type Letter = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";

/**
 * COMP-22 step 2: the eight mouth pictures of the instant pack. A is the rest picture itself; B to H are the COMP-20 drawn mouths on the same cutout
 * (everything outside the mouth box stays byte for byte). Each is a full picture PNG, the form the pack's shape step already takes.
 */
export async function drawMouthShapes(rig: Rig): Promise<Record<Letter, Buffer>> {
  // an open reference: A is the drawn closed mouth, B to H open the original step by step (nothing is drawn over the real open mouth)
  if (rig.openRest) return { A: Buffer.from(rig.cutout), ...(await openedShapes(rig.cutout, rig.openRest, ["B", "C", "D", "E", "F", "G", "H"])) } as Record<Letter, Buffer>;
  const { box } = rig.mouth, set = await drawMouthSet(rig.cutout, [box.x, box.y, box.w, box.h], rig.faceHeight);
  const out = { A: Buffer.from(rig.cutout) } as Record<Letter, Buffer>;
  for (const letter of Object.keys(set.frames) as DrawnLetter[]) out[letter] = Buffer.from(set.frames[letter]);
  return out;
}
