// Child process for codingPartsFirstMultiProcess.test.ts (not a test file: the name has no .test). It opens the shared hub.db through the normal db module
// (same pragmas, WAL), appends and replaces coding messages against one session and prints one JSON line of what it stored.
// usage: bun run tests/helpers/codingSeqWorker.ts <workerId> <personId> <sessionId> <appends> <replaces>
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";

const [wid, personId, sessionId, nA, nR] = [process.argv[2] as string, process.argv[3] as string, process.argv[4] as string, Number(process.argv[5]), Number(process.argv[6])];
const text = (t: string): CodingPart => ({ type: "text", text: t });
const mine: string[] = [];
const replaced: Record<string, string> = {};
const errors: string[] = [];
let appends = 0; let replaces = 0;
for (let step = 0; step < nA + nR; step++) {
  // Every fourth step is a replace once there is a message of this worker's own to edit; the rest append.
  const doReplace = replaces < nR && mine.length > 0 && (appends >= nA || step % 4 === 3);
  try {
    if (doReplace) {
      const id = mine[replaces % mine.length] as string; const t = `w${wid} edit ${replaces}`;
      replaceCodingMessageParts(personId, id, [text(t)]); replaced[id] = t; replaces++;
    } else if (appends < nA) {
      const r = appendCodingMessage({ sessionId, personId, role: appends % 3 === 0 ? "user" : "agent", parts: [text(`w${wid} msg ${appends}`)] });
      mine.push(r.id); appends++;
    }
  } catch (e) { errors.push(String((e as Error)?.message ?? e).slice(0, 80)); if (doReplace) replaces++; else appends++; }
}
console.log(JSON.stringify({ wid, mine, replaced, errors }));
