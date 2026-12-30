---
type: reference
audience: developer
---
# Tool registry

Every chat tool Home builds in is declared once, in `backend/src/lib/toolRegistry.ts`, with what the model sees, who may call it and what running it needs. The offer list and the turn read that entry. Package tools are declared by their `manifest.json`.

## The record

| Field | What it holds |
|---|---|
| `id` | The id the model calls. |
| `spec` | Name, description and argument schema in the offer list and the benches. |
| `turnSpec` | The spec one turn sends, or null when the turn may not have the tool. |
| `offer` | The gate name, bench row and priority that decide whether a turn offers it. `off` means `budget.ts` adds it itself. |
| `who` | `roles` allowed to call it (`gate`: the tool's own gate decides) and `flag`, the `TurnState` boolean the gate sets. |
| `access` | `read`, `write`, or `by_action` when it depends on the call. |
| `undo` | `none` or `tool_undo`. |
| `approval` | `none`, `confirm` or `spend`. No card is built from it yet. |
| `audit` | `self` when the tool writes its own `tool_audit` row, else `none`. |
| `accountReads`, `accountAsks` | Account tools: the actions that read the account, and the writes a follow-up may still ask about. |
| `decides` | `registry`: the policy node decides from the record. `own`: the tool has its own branch in `nodes/policy.ts`. |
| `taint`, `refusal`, `check` | `registry` entries only: whether untrusted text blocks the call, the recorded refusal reason, and a further per-call rule. |

For `registry` entries the policy node enforces `who`, `taint` and `check`. `access`, `undo`, `approval` and `audit` describe the tool; the branches and run functions do the work.

## Add a tool

1. Write the spec and the run function in the tool's own file under `backend/src/lib/`.
2. Add an entry to `REGISTERED_TOOLS`. A household service tool also goes in `HOUSEHOLD_TOOLS` and uses `householdEntry`.
3. Set the gate in `turnMachine/toolGates.ts`, and run the tool from `turnMachine/nodes/tool.ts`. A tool that asks for a yes also needs a branch in `nodes/policy.ts`.
4. Give it a bench row, and read rule 1 of [the design rules](../design/RULES.md) on the offered-tool budget.
5. Add its name to `backend/tests/toolRegistryComplete.test.ts` and `toolRegistrySpecs.test.ts`, then run `cd backend && bun test tests/toolRegistryComplete.test.ts tests/toolRegistry.test.ts tests/toolRegistrySpecs.test.ts`.

`toolRegistrySpecs.test.ts` pins what the model is shown. A deliberate wording change is re-pinned with `UPDATE_TOOL_SPECS=1`.

## Tools with a package too

Calendar, code, house, mail, mealie, money, paperless and uptime also ship a package manifest, for pages and permissions. The manifest is the one definition of their offer row and listed arguments: the entry takes both with `fromManifest`, so never write them in the registry. `toolOneDefinition.test.ts` fails if one does.
