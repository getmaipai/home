---
title: "Pick a provider like picking a model"
type: design
audience: developer
---

# Pick a provider like picking a model

Status: proposed, 2026-12-26. Ledger: `provider-pick-2026-12-26` (P1 to P5).

A person picks a provider and a model in one control. Any coding coordinator can start a helper on any provider when told to. Paid helpers ask first or stay inside a spending limit. The owner approved plain chat on an outside provider on 2026-12-27; rule 11 is edited when that item is built.

## Depends on

The Phase 2 helper-session code (`lib/codingChildren.ts`, `lib/codingAccounts.ts`, `lib/codingOutside*.ts`), which is on `wt/p2-final` and not on `main` when this note was written. Nothing here starts before it lands.

## What blocks it today

| Block | Where |
|---|---|
| An outside agent can never start another outside agent | `spawnChild` |
| The only Home tool starts a local helper | `homeToolsFor`, `START_LOCAL_HELPER` |
| The local coder is offered no Home tool: it runs on Pi with MCP off | `homeToolsFor`, `codingPiLaunch.piArgv` |
| Claude Code and Codex get no Home tool either yet: nothing fills the adapter's `mcpServers` hook or calls `codingHomeMcp` | `codingAcp`, `codingHomeMcp` |
| No coding run records usage: `recordUsage` has no callers, and nothing supplies a price | `codingAccounts` |
| The Claude API worker is refused at session start | `createCodingSession` |
| There is no OpenAI API worker, only a stored key and a usage agent name | `codingAccounts`, the worker enums |
| There is no spend limit for outside work (`lib/spendCap.ts` counts model calls, minutes and pages) | none |
| Chat runs only on the Stack's engines | RULES.md rule 11 |

## Reuse check

| Part | Reused | Considered and not used |
|---|---|---|
| Key proxy to a provider | The hub gateway at `/code/v1` (`routes/codeGateway.ts`): transport, key, person, rate, queue, input and output floor, token ledger. It gains a provider target. | A second proxy. LiteLLM's proxy: a separate service with its own key store and spend database, a second definition of both. |
| Spend ledger | `coding_usage`, `recordUsage`, `codeGate`'s daily token ledger. The decision function is the one money cap; DEV-06 uses it for unattended work. `lib/unattendedUsage.ts` keeps its count caps. | LiteLLM budgets, for the reason above. `lib/spendCap.ts` counts calls, minutes and pages, not money. |
| Prices | A cost the agent reports, when it does. Otherwise the model price table from the LiteLLM repo (data only, MIT), downloaded at a pinned version. A model in neither is unknown, so it asks. | Typing prices into Home. |
| Provider list | The worker registry in `codingTurns` and the accounts rows in `codingAccounts`, extended, not copied. | A new list beside them. |
| Picker and approval card | Kit model selector and the existing permission card. | A Home component (rule 9). |

## One provider list

One registry on the hub is the only definition of a provider. Each row has: id, company, how it signs in, where its model list comes from, which effort values it takes.

| Provider | Worker id | Company | Signs in with | Cost known as |
|---|---|---|---|---|
| Local coder | `local` | none | nothing | free |
| Claude Code | `claude-code` | Anthropic | this computer's Claude login | plan windows |
| Codex | `codex` | OpenAI | this computer's ChatGPT login | plan windows |
| Claude API | `claude-api` | Anthropic | the person's own key | dollars |
| OpenAI API | `openai-api` (new) | OpenAI | the person's own key | dollars |

`GET /api/coding/providers` returns the rows this person may use, with the reason for each one they may not (today's lines from `outsideSetupLine` and `outsideRefusalLine`). Models come from the Stack for local, from the adapter's offered list for Claude Code and Codex, and from the provider's model list call, made with the person's key, for the two APIs. That call is a new outbound connection and gets a privacy page row.

The record change goes spec first: `openai-api` joins the worker values in `commons/spec`, then the hub.

## One picker

One kit model selector, grouped by provider, is used in three places: new session, the helper approval card and new chat. It shows the company name on every outside row, and wherever a provider's name appears (picker, card, chat) a tiny note says who receives the text, for example "Codex: sends to OpenAI". Before building, check what the kit `ModelSelector` element supports; a missing group or badge is a `commons` change first (rule 9). A child or teen sees no outside row and no reason for its absence (C10): the server leaves the rows out.

## Helpers from any coordinator

- `start_local_helper` becomes `start_helper {brief, title?, provider?, model?, effort?}`, with `list_providers` beside it. A missing provider means local.
- ACP agents (Claude Code, Codex) get the tools over MCP passthrough. This wires the adapter's `mcpServers` hook to `codingHomeMcp`, which is built but not connected today. Pi workers (local, Claude API, OpenAI API) get the same tools from a Home extension file passed with `-e`, the way Home already registers Pi tools. The extension calls the hub; it holds no key.
- "When told to": the model decides to call the tool (rule 1). No word list reads the person's sentence. The server decides whether the start runs, asks or is refused.
- Unchanged: one level of depth, `coding.max_children_per_session` (4), `coding.max_external_sessions`, the admin's per-person providers and highest mode, the adult check, the credential check, the fence. A helper starts in ask mode (plan for a review), whatever the parent's mode. A parent's mode or allowances are never handed down.
- Removed: the line in `spawnChild` that refuses an outside helper from an outside or agent caller. The spend gate below replaces it.
- A robot, API key or unattended caller never gets an approval. Its start waits as a card for the person.

## Spending gate

One server function decides every outside start and every outside turn: `lib/providerSpend.ts`. It runs after the adult, admin, credential and fence checks and returns start, ask or refuse.

- A person sets an allowance for each provider, under a ceiling the admin sets. The default is none, so every agent-started outside helper asks (owner, 2026-12-27).
- API providers: dollars per day.
- Claude Code and Codex: the setting is Ask (default), a number of helpers per day, or No cap (owner, 2026-12-27). No cap starts without a card, inside the admin's ceiling, the live-helper caps and the plan's own limits.
- Unknown price means ask.
- The card names the provider, the company that receives the brief and the workspace text, the model, and the most the helper may spend. Approving covers that helper only, up to that amount.
- Every outside run records its tokens and cost through `recordUsage`; wiring that is part of the gate, since no run calls it today.
- The allowance is reserved when the helper starts and settled from `coding_usage`. A helper that reaches its amount stops with a card. It never continues silently.
- A limit is per provider, so setting one is consent to send to that company without a card.
- A helper the person starts themselves by pressing Start needs no second card. Its amount is still enforced.
- A helper started from the chat `code` tool still needs the person's tap (rule 1, third amendment). Allowances apply only to starts by a coding session's own agent.
- "Limit reached" uses the card and the Notifications surface (S6). No new status surface.
- Admins see each person's allowance ceiling and yes or no per provider, never that person's spend, titles or briefs (rule 6a).

## OpenAI and Claude API workers

Both run on the Pi path with the provider set to the company and the model set from the pick. The `coding.companion_tone` voice block is left out of their instructions, and of every outside agent's. The API key stays on the hub: the run talks to the `/code/v1` gateway with its per-session key, and the gateway adds the person's provider key and forwards. The key never enters the sandbox, a log or an event. Token counts and cost go to `coding_usage` with agent `claude_api` or `openai_api`.

## Plain chat on a provider

Approved by the owner on 2026-12-27. The rule 11 exception below is added to RULES.md, with `Owner-approved`, when PICK-05 is built.

A chat with an outside provider is a conversation with a provider workspace: no project, no files, no tools, plan mode. It reuses the coding session and the chat-attached workspace from the merge of Code into chat. It does not go through `turnMachine` or `llm.ts`, so the household's chat path is unchanged.

- Needs Coding permission: the same access check as a coding session, on top of adult (owner, 2026-12-27).
- Adults only, written only. Never spoken, robot, guest, child or teen.
- No memory, no companion voice, no household data. Only what the person types.
- It keeps the crisis handling (C6) and the credential catch (rule 1) on the input and output, using the same floor the `/code/v1` gateway runs (`codeSafety`), since it does not pass through `turnMachine`.
- The input and output pass the adult CSAM check. The provider's own refusals pass through.
- The conversation shows the provider and company on every reply, with the tiny note.
- The same allowance applies.

## Rules check

| Rule | Finding |
|---|---|
| 0 | No conflict: every outside path is adult only, checked on the server at each start and send. |
| 1 | No conflict while chat starts keep the tap. |
| 1, 16-tool cap | Not touched: `start_helper` is a coding agent tool, not a chat tool. |
| 2, 3, 4 | **Conflict (P5 only):** Home would not control an outside model's template, sampling or window. |
| 6 | A failed provider shows its reason and never falls back to another provider silently. |
| 6a | No conflict with the admin view above. |
| 9, 9b | Kit selector only; any gap is a `commons` change. |
| 10 | **Conflict (P5 only) if skipped:** an outside reply must pass the delivery check. |
| 11 | **Conflict (P5):** "Home talks to the engines the Stack installs, pins and tests, and to nothing else." Owner change required. |
| 14 | No conflict: companion voice never goes to a provider. |
| S6 | No conflict. |

Coding agents on outside providers are an existing Phase 2 decision; RULES.md does not yet say so for rule 11. The wording below covers both.

Approved wording for rule 11: "Exception: an identified adult with Coding permission may pick an outside provider, with their own login or key, for a coding session or a written plain chat. The chat names the company that receives the text. The household's chat engine, its companions, memory and voice never use it. Crisis handling, the credential catch and the delivery check apply to it as to every chat."

The org promise "nothing leaves the home" is already narrowed for outside agents by the notice before first send. Plain outside chat widens that, so it needs the same notice and a privacy page row.

Rule 11 is read here as covering chat. If the owner reads it as covering coding workers too, PICK-04 also waits for the change.

## Build order

PICK-03 (spend gate), PICK-04 (API workers), PICK-01 (local coordinator), PICK-02 (any coordinator), then PICK-05, which makes the rule change.

## Owner decisions, 2026-12-27

1. Plain outside chat is allowed, with Coding permission and a tiny note where the provider is named.
2. No allowance by default: always ask.
3. Subscription providers have a per-provider setting: a cap or no cap.

## Supersedes

The Phase 2 rule that an outside agent never starts another outside agent (`docs/dev/code-subsessions.md`), replaced by the spend gate. Nothing in RULES.md until the owner changes it.
