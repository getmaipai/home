// CODE-08 step 6a: one counter that every write to coding_messages or its copy (the turn-parts table) bumps, so a memo of a compare is good only
// for the same generation inside the same synchronous tick (see memoizedPartsRead in codingReadFromParts.ts). A writer that forgets to bump would
// leave a stale answer for the rest of one tick at most; the memo is dropped by a microtask, so it never outlives the request that made it.
let generation = 0;
export function bumpTranscriptGeneration(): void { generation++; }
export function transcriptGeneration(): number { return generation; }
