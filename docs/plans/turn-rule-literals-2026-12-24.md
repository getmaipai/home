# Four turn-path literals the rule-budget lint counts (2026-12-24)

Status: accepted by the peer on 2026-12-24, pending the architect pass. This record names four literals in the turn machine so the rule-budget lint (U0b) can mark them. It changes no rule in `docs/design/RULES.md` and adds no behavior.

## 1. Typed No on an approval offer (`approval.typed_no`)

`turnNext.ts` (`isTypedRefusal`) reads a typed refusal as a decline when the pending ask is an approval offer or belongs to the latest turn. It matches only a whole message that is no, nope or nah, optionally followed by thanks, thank you, don't or stop, in any case, with trailing punctuation: "no", "nope.", "no thanks", "no thank you", "nope thanks", "no don't", "no stop". A longer message, such as "no problem, go ahead" or "No, please do it", is not a refusal and goes to the model with the pending approval in context, as any unparsed answer does. The rule only declines, the safe direction. Text never approves a pending approval; only a tap does.

## 2. Tools kept under the cap (`tools.keep_pointed_at`)

`budget.ts` keeps four picture tools when the conversation has a picture, and four music tools when music is in the conversation, when the tool cap would otherwise drop them. The flags are structural facts about the conversation, never the person's wording. These lists choose which tools are offered to the model. They never decide whether to search or how to answer.

Where the keep applies, exactly: the keep-list is read only by the music shrink and the studio shrink in `withTurnToolGates`. Two later steps ignore it when the set is still over the cap: the voiceover swap can drop `edit_picture` (it is in `VOICEOVER_SWAP_ORDER`), and the last step drops `investigate_screen` and then `self_knowledge`. `identify_thing` and `who_is_that` are in no drop step.

What happens today: a tool that is not in the offered set for a turn is not in the model's tool list, so the model cannot call it on that turn. The keep-lists make that less likely for tools the conversation points at. The limit is stated, not hidden: under a small cap, an unlisted tool is unreachable until a later turn offers it. No separate request path exists.

## 3. Robot named in the message (`context.robot_named`)

`context.ts` adds the read-only robot status record to the turn context when the message says "robot" or names a paired robot. This is context, not a tool: no device-list tool exists, so a replacement would be a new tool and not a small change. The literal stays as a named rule. The record is read-only and adds nothing to turns that do not name a robot.
