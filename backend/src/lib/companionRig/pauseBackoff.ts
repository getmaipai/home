// The wait for a transient Stack pause, shared by the pack maker and the automatic mouth and eye lookup so neither copies it (and neither imports the other).
/** 15 s, 30 s, then 60 s, until 10 minutes have passed in all. */
export const PACK_PAUSE_BACKOFF_S = [15, 30, 60] as const;
export const PACK_PAUSE_BUDGET_S = 600;
