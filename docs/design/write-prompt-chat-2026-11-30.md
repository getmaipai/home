# `write_prompt` chat tool (WRITE-PROMPT-CHAT-01, 2026-11-30)

Rule it serves: help OR accept. When a person gives only an idea for a picture or a clip in chat, the model calls `write_prompt`
(`backend/src/lib/media/writePromptTool.ts`), which runs the one shared `writePrompt` unchanged and returns the paragraph as text. The
model shows it and asks whether to make it or change it; the make tool runs only on a later turn with the text the person approved.
When the person gives a finished prompt, the model passes it to the make tool exactly as typed and never calls `write_prompt`.
"Draft first" and "make this one better" already exist as `generate_video` `draft` and `edit_video` `make_it_better`; the writer feeds them.

- **Gates.** Offered only when a picture or video tool is offered on that turn (same age, surface and household gates, decided by
  `toolGates.ts`); a forged call on any other turn is refused by `policy.ts` (`writePromptAllowed`). The person's idea and the written
  text both go through `promptCheck` for their age band; a refusal is a failed tool outcome the model answers around.
- **Failure.** Writer not ready, bad arguments or a thrown error are a failed outcome only; the answer is never failed (rule: a failed tool
  never fails the answer). Nothing is made by this tool.
- **Cap.** The model's offer set stays at most 16 (rule 1). `write_prompt` is set aside while every existing shrink runs, then joins if
  there is room; on a full media turn only `make_speech`, then `change_voice`, give way for it; if that is not enough it is left out.
  No other offer set changes. Bench row: `write-prompt-tool`.
- **No model-specific code.** No engine grammar or model name lives in the tool; the writer's own rules apply.
- **One definition.** `lib/media/writeFor.ts` is the single "write it for a person" step (typed-words check, cast split, `writePrompt`, written-text check). `POST /api/composer/write` and this tool both call it; they differ only in how the cast is resolved (page ids versus names the model gives).
- **Bench.** `backend/scripts/bench/datasets/write-prompt-tool.json`.

## Supersedes

Nothing. It adds a tool beside `generate_video`'s `draft` flag and `edit_video`'s `make_it_better`; it does not replace them.
