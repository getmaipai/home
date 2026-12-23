// MEM-03: whether quiet extraction holds risky facts for review. Always on in
// production; the shared test preload turns it off so the older judge tests
// (which assert what a saved fact writes) keep their meaning, and the review
// tests turn it on.
let holdRisky = true;
export const reviewHoldEnabled = (): boolean => holdRisky;
export function __setReviewHoldForTests(on: boolean): void { holdRisky = on; }
