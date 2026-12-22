/** Bounds ordinary Stack requests, including model calls. */
export const STACK_REQUEST_TIMEOUT_MS = 30_000;
/** Bounds converted speech generation. */
export const CONVERTED_SPEECH_TIMEOUT_MS = 120_000;
/** Bounds Stack coding requests that may take longer than ordinary calls. */
export const STACK_CODING_TIMEOUT_MS = 180_000;
/** Bounds Stack job requests. */
export const STACK_JOB_TIMEOUT_MS = 150_000;
/** Bounds Stack health priming requests. */
export const STACK_PRIME_TIMEOUT_MS = 5_000;
/** Bounds browser relay requests made by the turn tool. */
export const BROWSER_RELAY_TIMEOUT_MS = 20_000;
/** Bounds one page note model call. */
export const PAGE_NOTE_CALL_TIMEOUT_MS = 12_000;
/** Bounds a turn's entity library lookup. */
export const TURN_ENTITY_LOOKUP_TIMEOUT_MS = 4_000;
/** Bounds a source segment download from Stack. */
export const SEGMENT_SOURCE_TIMEOUT_MS = 120_000;
/** Bounds one Stack health probe. */
export const STACK_HEALTH_PROBE_TIMEOUT_MS = 3_000;
/** Bounds ordinary Stack HTTP helper requests. */
export const STACK_HTTP_TIMEOUT_MS = 15_000;
