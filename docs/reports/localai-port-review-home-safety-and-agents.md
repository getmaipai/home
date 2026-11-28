# LocalAI port review: Home safety and agents

## Summary

Reviewed the requested commits, related fix-ups, tests and stated backlog rows.
Verified two defects: teen bindings can receive capabilities, and failed Quick Connect retries can lock a source after a code was already approved.
Other listed slices are incomplete or unwired as their backlog rows state; no tests were run for this read-only review.

## Defects

### HIGH

- **HD-1 - `b795218cc`** - [pairing.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-nimble-badger-localai-review/backend/src/lib/inbound/pairing.ts:50), [decide.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-nimble-badger-localai-review/backend/src/lib/inbound/decide.ts:49). A teen pairing created with `capabilities: ["remind"]` stores that grant, and `decideInbound` returns it for a teen because only the child band is specially stripped. If a paired teen message reaches the policy path, it can carry agent tools despite the inbound acceptance requiring no agent tools for minors. Strip capabilities for both child and teen bands in pairing and decision layers. Add a test creating a teen pairing with a write capability, redeeming it, then passing its binding through `decideInbound`; assert no tools.

### MEDIUM

- **HD-2 - `76b702b45`** - [quickConnect.ts](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-nimble-badger-localai-review/backend/src/lib/quickConnect.ts:158), [quickConnect route](/Users/jessetorres/Developer/github.com/getmaipai/wt/home-nimble-badger-localai-review/backend/src/routes/quickConnect.ts:185). After one valid approval, a duplicate request for that already-approved code fails `approveQuickConnect`; the route then calls `recordQuickConnectWrongGuess`. That function increments the source counter even though the code is not pending. Ten duplicate/replayed submissions from the same address lock the source and prevent its other pending pairings from being approved for five minutes. Increment source lockout only for genuine wrong-code attempts, not already-approved/consumed/expired requests; test a valid approval followed by ten retries and verify a different pending code from that source remains approvable.

## Unwired or dead

- `houseFloor` is exported and tested but not called by production code; HOUSE-FLOOR-01 says wiring waits on HOUSE-04.
- `createInboundPairing`, `redeemInboundPairing`, `decideInbound`, and `pollOnce` have no production setup/loop/binding store. The receiver has no webhook signature or secret comparison; it relies on outbound `getUpdates` polling. There is no replay persistence across polls/restarts: `offset` is supplied and returned, and the caller that persists it is absent. No production pairing creator exists, so who may create a pairing remains unimplemented. This matches the open INBOUND rows.
- `readCalendar` and the ICS parser are test-only, with no registered tool, storage, fetch or policy taint path, as the calendar backlog note says.
- `decideSave` and `decideUndo` are test-only pure functions; the workspace row explicitly says they are unwired.
- `BACKGROUND_READ_TOOLS` admits tools by name before age or tool-specific gates. The rest of policy still runs after this check; no direct bypass was verified. Background run creation is not wired, as the ACT row’s related commit records.

## Rows whose status is untrue

- **ACT-POLICY-ALLOWLIST-01** - The checked box says done, but the same row specifies background runs and calls for `scripts/check.sh --pre`; the landed change says nothing sets `TurnState.background` yet and leaves scheduling/wiring to another row. The policy helper and node gate exist, but no production background-run path was found. The complete unattended-run outcome is not yet true; status says the row only covers the allowlist slice.
- **TOOL-INTENT-LINE-01** - The row says landed. `recordToolResult` uses `recordToolAudit`, which swallows write errors. If the tool succeeds but result-row insertion fails, restart sees intent without result and labels the completed action “unknown.” This is conservative and does not repeat the action; no requirement that the result row be durable on success was stated, so no separate defect filed.
- **PRIVACY-LEVEL-PROOF-01** - The checked box says done, but the proof scans only literal `.insert(table)` calls in `.ts` files, and its writer inventory only lists four tables. Writers using raw SQL or another persistence API would not be found. No such omitted production writer was verified in the reviewed paths; treat this coverage limitation as **unverified**, not a confirmed defect.
- **HOUSE-FLOOR-01** - Correctly open: the tested pure floor function is unwired and the acceptance requires wiring, logged overrides and access-list coverage.
- **WORKSPACE-RULES-01** - The checked status is accurate: the approved design record exists and is indexed.
- **WORKSPACE-STORE-01** - Correctly open: the first decision slice is unwired; storage, grants, change sets and trash remain.
- **INBOUND-CONNECT-01 / INBOUND-TELEGRAM-01** - Correctly open: pairing/receiver are in-memory pure slices and the receiver is not started or connected to turns.
- **AGENT-ACTION-BENCH-01** - Correctly open: the deterministic fixtures exist; model runs, pass bar and browser case are absent.
- **WRITE-ROUTE-COVERAGE-01** - The test checks anonymous writes only for routes outside the allowlist. All allowlisted routes are accepted without exercising their protocol-specific proof. Its row says those routes are explicitly allowlisted, so that part is intentional; a missing auth check inside an allowlisted handler remains **unverified** by this test.
- **PAIR-INVITE-01** - Correctly open according to the row: items 1, 5, 6 and 7 remain open; lockout fix item 4 is marked HAVE.
- **Calendar read-only ICS slice** - Correctly described as a first slice in the calendar backlog; no standalone completion row is marked done.
