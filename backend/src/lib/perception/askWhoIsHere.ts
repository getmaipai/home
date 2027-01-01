// Rules I12 and I13: a face in view that reached nobody may be asked about. It is never said unprompted: it rides, as one line of guidance,
// on a turn a recognized adult opened, once per face. The answer is learned by the introduction path like any other. Memory only.
import { unnamedInView } from "@/lib/perception/faceInView";
import { parseNaming } from "@/lib/perception/naming";

const asked = new Map<string, Set<string>>();

export function whoIsHereLine(deviceId: string, utterance: string, now: number): string | null {
  const face = unnamedInView(deviceId, now);
  if (!face || parseNaming(utterance) !== null) return null;
  const done = asked.get(deviceId) ?? new Set<string>();
  if (done.has(face)) return null;
  done.add(face);
  while (done.size > 50) done.delete(done.values().next().value!);
  asked.set(deviceId, done);
  return "Someone you have not met is in view. After answering, if it fits the moment, you may politely ask who they are, in one short question. Never describe them or guess who they are. Skip it if the talk is serious or private.";
}

export function __resetWhoIsHereForTests(): void { asked.clear(); }
