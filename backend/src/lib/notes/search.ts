import { and, desc, eq, notExists, or } from "drizzle-orm";
import { db } from "@/db";
import { noteChunks, noteEmbeddings, notes } from "@/db/schema";
import { embed } from "@/lib/llm";
import { bufferToVector, cosineSimilarity, vectorToBuffer } from "@/lib/memory";
import { reciprocalRankFusion } from "@/lib/retrieval/rrf";
import { listNotes, searchNotesLexical, type NoteResult } from "./store";
import { visibleVaults, type NotesActor } from "./access";

type Embedder = (texts: string[]) => Promise<unknown>;

/** Embeds every chunk that has no vector yet, up to `limit`. Idempotent:
 * chunks already carrying a row in note_embeddings are skipped, so running
 * it again after a success embeds nothing new. On a failed embedder call it
 * writes nothing and reports 0. Returns how many chunks were embedded. */
export async function embedPendingNoteChunks(embedder: Embedder = embed, limit = 32): Promise<number> {
  const pending = db
    .select({ chunkId: noteChunks.id, text: noteChunks.text })
    .from(noteChunks)
    .where(notExists(db.select().from(noteEmbeddings).where(eq(noteEmbeddings.chunkId, noteChunks.id))))
    .orderBy(noteChunks.id)
    .limit(limit)
    .all();
  if (!pending.length) return 0;

  const payload = embedPayload(await embedder(pending.map((p) => p.text)));
  if (!payload || payload.vectors.length < pending.length) return 0;

  const rows = pending.map((p, i) => ({ chunkId: p.chunkId, model: payload.model, vector: vectorToBuffer(payload.vectors[i]!) }));
  db.insert(noteEmbeddings).values(rows).run();
  return rows.length;
}

interface EmbedOk { model: string; vectors: number[][] }
function embedPayload(result: unknown): EmbedOk | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  if (r.ok !== true) return null;
  // The real embed() nests its payload under `value`; test embedders may
  // return it flat. Accept either shape.
  const payload = (r.value ?? r) as Record<string, unknown>;
  return typeof payload.model === "string" && Array.isArray(payload.vectors) ? (payload as unknown as EmbedOk) : null;
}

/** Most embedding rows one search scores: a bound on the scan of a very large vault. */
const EMBEDDING_SCAN_CAP = 5000;

/** Hybrid notes search: lexical hits fused with vector hits via reciprocal
 * rank fusion. Without a queryVector the answer is exactly the lexical one. */
export function searchNotes(
  actor: NotesActor,
  query: string,
  opts?: { queryVector?: { vector: Float32Array; model: string }; limit?: number },
): NoteResult[] {
  const limit = opts?.limit ?? 10;
  const lexical = searchNotesLexical(actor, query);
  const queryVector = opts?.queryVector;
  if (!queryVector) return lexical;

  const allowed = listNotes(actor);
  const allowedById = new Map(allowed.map((n) => [n.id, n]));
  // Only the actor's visible notes, newest note first, so another person's rows can never crowd the scan.
  const vaultClauses = visibleVaults(actor).map((v) => and(eq(notes.vaultScope, v.scope), v.scope === "person" ? eq(notes.ownerPersonId, v.ownerPersonId!) : undefined));
  const embeddingRows = vaultClauses.length === 0 ? [] : db
    .select({ chunkId: noteChunks.id, noteId: noteChunks.noteId, model: noteEmbeddings.model, vector: noteEmbeddings.vector })
    .from(noteEmbeddings)
    .innerJoin(noteChunks, eq(noteEmbeddings.chunkId, noteChunks.id))
    .innerJoin(notes, eq(noteChunks.noteId, notes.id))
    .where(and(eq(noteEmbeddings.model, queryVector.model), or(...vaultClauses)))
    .orderBy(desc(notes.mtime))
    .limit(EMBEDDING_SCAN_CAP)
    .all();
  if (embeddingRows.length >= EMBEDDING_SCAN_CAP) console.warn(`[notes] embedding scan cap of ${EMBEDDING_SCAN_CAP} rows reached; the oldest notes were not scored`);

  // One entry per note: its best chunk (highest cosine above zero).
  const bestByNote = new Map<string, { score: number; note: NoteResult }>();
  for (const row of embeddingRows) {
    const note = allowedById.get(row.noteId);
    if (!note) continue;
    const score = cosineSimilarity(queryVector.vector, bufferToVector(row.vector));
    if (!(score > 0)) continue;
    const prev = bestByNote.get(row.noteId);
    if (!prev || score > prev.score) bestByNote.set(row.noteId, { score, note });
  }
  const vectorHits = [...bestByNote.values()].sort((a, b) => b.score - a.score).slice(0, 20);

  const fused = reciprocalRankFusion([lexical, vectorHits.map((h) => h.note)], (item) => item.id);
  return fused.slice(0, limit).map((f) => f.last);
}
