---
type: reference
audience: developer
---
# Tool registry

A chat tool is declared once, in `backend/src/lib/toolRegistry.ts`, with what the model sees, who may call it and what running it needs. The offer list and the turn read that entry. Ten tools are declared there; the others still use the older hand-written places.

## The record

| Field | What it holds |
|---|---|
| `name` | The id the model calls. |
| `listSpec` | Name, description and argument schema in the offer list and the benches. |
| `turnSpec` | The spec one turn sends, or null when the turn may not have the tool. |
| `offer` | The gate name, bench row and priority that decide whether a turn offers it. |
| `who` | `roles` allowed to call it, and `flag`, the `TurnState` boolean the gate in `toolGates.ts` sets. |
| `access` | `read` runs with no confirmation and no brake; `write` does not. |
| `undo` | `none` or `tool_undo`. |
| `approval` | `none`, `confirm` or `spend`. No card is built from it yet. |
| `audit` | `self` when the tool writes its own `tool_audit` row, else `none`. |
| `taint` | `refuse` stops the call while untrusted text (search results, a page) is in view. |
| `refusal` | The reason recorded when a call is refused. |
| `check` | Optional further rule for one call. It may tidy the arguments. |

The policy node enforces `who`, `taint` and `check`. `undo`, `approval` and `audit` describe the tool; nothing acts on them yet.

## Add a tool

1. Write the spec and the run function in the tool's own file under `backend/src/lib/`.
2. Add an entry to `REGISTERED_TOOLS`.
3. Add `fromRegistry("<name>")` to `VIRTUAL_TOOL_REGISTRY` in `backend/src/lib/projects/tool.ts`. Its place in the list is the order the benches read.
4. Set the `who.flag` boolean in `turnMachine/toolGates.ts`, and run the tool from `turnMachine/nodes/tool.ts`.
5. Give it a bench row, and read rule 1 of [the design rules](../design/RULES.md) on the offered-tool budget.
6. Add its name and id constant to `backend/tests/toolRegistry.test.ts`, then run `cd backend && bun test tests/toolRegistry.test.ts tests/toolRegistrySpecs.test.ts`.

`toolRegistrySpecs.test.ts` pins what the model is shown for the registered tools. A deliberate wording change is re-pinned with `UPDATE_TOOL_SPECS=1`.

## Not yet moved

Mail, calendar, browser, home control, code, money, the household services, notes, guided steps, media and the package tools. Move one by adding its entry, then deleting its branches in `nodes/policy.ts` and `nodes/model.ts`. A tool that asks for a yes needs that path added to the registry first.
