# Assistant work from Chat (CHAT-ASSIST-01)

## In short

Errands, scheduled tasks, price watches, moving media and the permission rules can be done from their screens but not from Chat. This adds one chat tool, `assistant`, with an `action` enum, that calls the same service functions and keeps the same gates.

## The tool

One virtual tool (registered like `start_project`), so it costs one slot of the measured budget, not six.

| Action | Calls | Card before it runs |
|---|---|---|
| `status` | errands, turn schedules, price watches, waiting approvals of this person | none (read, own rows only) |
| `errand_start`, `errand_answer`, `errand_stop` | `lib/errands/errand.ts` | stop only |
| `task_add`, `task_stop` | `lib/schedules/turnSchedules.ts` | stop only |
| `watch_add`, `watch_stop` | `lib/priceWatch/watch.ts` | add shows the price it read and asks (the screen's own confirm step); stop asks |
| `media_move` | `lib/handoff.ts` screens, then the screen's play route function | none |
| `rules_list`, `rule_set` | the settings keys `tools.<name>.mode` and `mail.send_allowlist` | `rule_set` always asks, naming the old and new value |

## Gates

- Offered only to an identified adult, on their own chat surface, outside a temporary conversation. Never to a child, a teen, an unknown speaker, a robot or a shared screen.
- Offer mode `conditional`, gate `assistantAllowed`, with its own bench row. It takes the place of the first offered of `get_score`, `writing_format`, `show_images` and `browser` when a turn would pass the model's cap, and is left out when none is offered (owner, 2026-12-17).
- Every action acts on the asking person's own rows. `rule_set` goes through `setSettingValue` with the person as actor, so a key they may not write is refused there.
- Arguments are grounded like any write tool: the policy node's existing untrusted-content (taint) rule applies, so text from a web page or mail cannot start a task or change a rule.
- A failed action never fails the answer (rule 6). No reply may claim an effect without a receipt.
- The model chooses the tool and the action (rule 1). No word list.

## Rule change needed

Rule 1 names the conditional set. This adds: "the conditional set also holds one assistant tool (errands, scheduled tasks, price watches, screen handoff and the person's own permission rules), offered to an identified adult on their own surface, with its own bench row; the cap of 16 still holds and this tool gives way first." Replaced 2026-12-17: see "Tool limit decision" below.

## Supersedes

The "no starting from chat" line of `errands-2026-12-16.md` and that part of backlog ERRAND-02.

## Not in this slice

Project start (already a tool). Device schedules (the house tool). Creating a browser session.

## Done when

A bench on the household model shows the tool called for a plain request of each action group, not called on the existing negative set, and the ten base tools do not regress; each action has a test through the real tool path; a minor's turn is never offered it.

## Architect verdict, 2026-12-16: NEEDS-RULE-CHANGE

The owner approved the rule 1 amendment on 2026-12-16. These amend the text above before any code:

1. Supersedes the "no starting from chat" line of `errands-2026-12-16.md` and that part of ERRAND-02.
2. The `assistant` call gets its own policy branch: `decide()`, grounding, refuse every write when the turn is tainted, and refuse unless an identified adult, not temporary, not background or inbound.
3. Add an `assistantOk` offer gate and drop the tool before `video.frame_to_picture` in the cap shrink.
4. `tools.*.mode` are household settings: a change needs an admin and the card says it applies to everyone. Writes use `setValue(actor, scope, key, value)`.
5. Move the adult checks of errands and price watches, and the play checks of `routes/handoff.ts`, into the shared functions.
6. A watch address passes grounding and taint before `createWatch` fetches it.
7. `status` reads errands, turn schedules and price watches; waiting approvals come from the approvals table for this person, or are left out.

## Bench result, 2026-12-17 (ASSIST-BENCH-01)

Household chat model on a test hub. Asks: 18 plain requests, 2 repeats. Recall: the existing rows, 3 repeats, with the tool offered and without.

- The tool was the first call for 27 of 36 asks (75 percent). Weakest: errands (the model often searches the web at once) and screen moves (the test hub had nothing playing).
- Existing tools: 42.2 percent recall with the tool offered against 43.5 percent without. Paired, 22 cases called a tool only with it and 27 only without it, which is inside the noise. The current-time row was lower (50 against 64 percent).
- A first, longer description lowered recall (38.8 against 42.9 percent), so the shipped description is short. Keep it short.
- No child or teen turn is offered the tool (tests).

## Found on a dev hub, 2026-12-17

- With the picture, music, video and film tools on, 16 tools are already offered, so the cap drops this tool on every adult chat turn. The bench hub had no media tools and offered 15, which is why it passed there.
- The turn then searches the web and can say it will keep looking, which is false. The same words were possible before this tool existed.
- Decided 2026-12-17: rarely needed tools give way first (see the next section).

## Tool limit decision, 2026-12-17

The owner chose to have rarely needed tools give way first. It supersedes "this tool gives way first" above, point 3 of the first architect verdict, and the rule 1 third amendment's wording. A full media turn can lose `browser`. `write_prompt` is placed after `assistant` and may take only `make_speech`'s or `change_voice`'s place.

Bench, full media set (household model, adult and spoken rows, 2 repeats): with `assistant` in place of `browser`, the existing tools were recalled 56.3 percent of the time against 55.3 percent with `browser`. No-tool rows called a tool 2.8 percent of the time in both. `show_images` stays in this set, and the test fixture has no `show_images` rows.
