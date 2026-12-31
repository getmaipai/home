// SHB-04 (docs/design/smart-home-bots-and-cameras-2026-12-31.md section 3): one question, every camera in an area.
// Pure module: the caller injects take and describe, so nothing here touches I/O.

export type AreaRef = { id: string; name: string; aliases?: string[] };
export type CameraRef = { id: string; name: string };
export type Taken = { ok: true; bytes: Uint8Array; mediaType: string } | { ok: false };

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX = 8;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function appearsAsWholeWords(haystack: string, needle: string): boolean {
  const words = new Set(normalize(haystack).split(" ").filter(Boolean));
  const parts = normalize(needle).split(" ").filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((part) => words.has(part));
}

export function camerasForArea(input: {
  area: string;
  cameras: readonly string[];
  entities: ReadonlyArray<{ id: string; area: string | null; name: string }>;
  areas: readonly AreaRef[];
  allowed?: readonly string[];
}): { area: { id: string; name: string } | null; cameras: CameraRef[] } {
  const spoken = input.area;
  const found = input.areas.find(
    (candidate) =>
      appearsAsWholeWords(spoken, candidate.name) ||
      (candidate.aliases ?? []).some((alias) => appearsAsWholeWords(spoken, alias)),
  );
  if (!found) return { area: null, cameras: [] };
  const wanted = new Set(input.cameras);
  const allowed = input.allowed ? new Set(input.allowed) : null;
  const cameras = input.entities
    .filter(
      (entity) =>
        wanted.has(entity.id) && entity.area === found.id && (allowed === null || allowed.has(entity.id)),
    )
    .map((entity) => ({ id: entity.id, name: entity.name }));
  return { area: { id: found.id, name: found.name }, cameras };
}

type Outcome =
  | { answered: true; description: string }
  | { answered: false };

async function lookOne(
  camera: CameraRef,
  take: (id: string) => Promise<Taken>,
  describe: (bytes: Uint8Array, mediaType: string, id: string) => Promise<string | null>,
  timeoutMs: number,
): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const work = (async (): Promise<Outcome> => {
      const taken = await take(camera.id);
      if (!taken.ok) return { answered: false };
      const description = await describe(taken.bytes, taken.mediaType, camera.id);
      if (description === null) return { answered: false };
      const trimmed = description.trim();
      if (trimmed === "") return { answered: false };
      return { answered: true, description: trimmed };
    })();
    const limit = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => resolve({ answered: false }), timeoutMs);
    });
    return await Promise.race([work, limit]);
  } catch {
    return { answered: false };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function lookAcross(input: {
  cameras: readonly CameraRef[];
  take: (id: string) => Promise<Taken>;
  describe: (bytes: Uint8Array, mediaType: string, id: string) => Promise<string | null>;
  timeoutMs?: number;
  max?: number;
}): Promise<{ text: string; answered: string[]; silent: string[] }> {
  const max = input.max ?? DEFAULT_MAX;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const asked = input.cameras.slice(0, max);
  const outcomes = await Promise.all(asked.map((camera) => lookOne(camera, input.take, input.describe, timeoutMs)));

  const answeredIds: string[] = [];
  const silentIds: string[] = [];
  asked.forEach((camera, index) => {
    if (outcomes[index].answered) answeredIds.push(camera.id);
    else silentIds.push(camera.id);
  });

  const sentences: string[] = [];
  if (answeredIds.length === 0) {
    sentences.push("None of the cameras there answered. Check the Home Assistant connection and ask again.");
  } else {
    for (let index = 0; index < asked.length; index += 1) {
      const outcome = outcomes[index];
      if (outcome.answered) sentences.push(`${asked[index].name}: ${outcome.description}`);
    }
    if (silentIds.length > 0) {
      const names = asked.filter((_camera, index) => !outcomes[index].answered).map((camera) => camera.name);
      if (names.length === 1) sentences.push(`${names[0]} did not answer.`);
      else if (names.length === 2) sentences.push(`${names[0]} and ${names[1]} did not answer.`);
      else sentences.push(`${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} did not answer.`);
    }
  }
  if (input.cameras.length > max) {
    sentences.push(`I looked through the first ${max} of ${input.cameras.length} cameras.`);
  }

  return { text: sentences.join(" "), answered: answeredIds, silent: silentIds };
}
