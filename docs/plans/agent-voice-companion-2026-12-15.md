# The Code agent's voice: working habits first, the companion second (design plan, 2026-12-15)

The reference agent feels human mostly because of working habits, which Home's own prompt switches off today. The companion supplies a name, a tone and the speaking voice. Build the habits for everyone, add a small typed voice block, and prove both with a blind test.

Page type: design plan (a working record, never published as a docs page). Audience: developer. Status: proposed, for the architect's verdict (item `AGENT-VOICE-2026-12-15`). Web only. Nothing here is built.

It sits beside [the Code and Chat web parity plan](code-web-parity-2026-12-15.md) and [the supervision plan](skydive-control-2026-12-15.md) and edits neither. Those cover controls. This covers character: how the agent speaks, narrates, reacts, owns a mistake, asks, and hands back the next step.

## Supersedes

- `backend/src/lib/codingOpencode.ts` `SANDBOX_PROMPT`, the lines "Keep answers short and plain. Say what you changed and where." and "do not apologise": item AV1 replaces them with the habit list below. The sandbox facts in that prompt stay.
- Parity item R4, "Code passes a speech adapter": extended by item AV5, which names the voice. Without it a Code reply is read in the voice of the person's latest Chat conversation.
- Home [RULES.md](../design/RULES.md) rule 14, for Code only (owner, 2026-12-16): the voice block may be prompt prose while `coding.companion_tone` is on. This also replaces decision 3's condition: AV4 is built before the bench, off by default. The humor lines below are shortened in `codingInstructions.ts` so the block stays within 40 words, and a household companion's name reaches only its author's agent.
- Nothing in either earlier plan is replaced. The section "How this changes the two earlier plans" lists each item that gains a voice dimension.

## What makes the reference agent feel human

Evidence: three screen recordings, ten stills, and the audio transcript. The spoken voice in the recordings is a read-aloud of the written reply, sentence by sentence, so the character lives in the text. Product names are replaced by a bracket below.

| # | Behavior | The phrase that shows it |
|---|---|---|
| 1 | Says what it is about to do before it acts | "Good! Backup created. Now let me build the experimental v1_6 branch" and "This is a much bigger story. Let me add a section for it." | <!-- prose-lint: allow -->
| 2 | Says what went wrong and what it tries instead | "The script is having trouble connecting to GitHub. Let me check if there's a network issue or if we need to authenticate. Let me try a different approach" |
| 3 | Says when it is waiting | "The build is still running. Let me wait a bit and check the output" |
| 4 | Asks for the one missing fact, after trying | "About forehand: I couldn't find it. Can you give me the full path?" |
| 5 | Owns a mistake with the specifics, once, with no apology loop | "I'd have shipped the wght axis and told you it worked, and you'd have seen SF Pro Rounded the whole time. Same mistake as the first design-system pass, caught a different way." |
| 6 | Names what is not verified beside what is | "Prep tool reports 0 songs indexed, this may need investigation" inside a summary whose other rows are checked |
| 7 | Ends with the state and one next step or one question | "Switch to Ledger or Signal and tell me what you see." and "What's next? Still want to push it further, or ready to call it done?" |
| 8 | Leaves things resumable when told to pause | "Got it. The page is live at [address] and the artifact is published. Everything's saved in the repo. Pick up whenever you're ready." |
| 9 | Matches the person's length and takes a compliment in one line | "Hi" gets "Hey. Where do you want to pick up?" and "Whoa this is pretty good" gets "Glad you like it." |
| 10 | Reacts to a real finding like a colleague | "Holy shit! [The bridge] is a whole other layer." followed at once by what it means for the task | <!-- prose-lint: allow -->

Rows 1 to 9 are habits. Only row 10's strength, and the casual register throughout, is tone.

The interface around the replies uses plain words and a name: "[Name] asks", "[Name] suggests", "Waiting for [Name]", "Take back", "Needs you", "Asks first", "Edits by itself", "Plans only", "Or type your own answer", "Starts fresh. This chat stays as it is."

### What is not verified

- The reference agent's instructions were not seen. The habits may come from its prompt, its agent program or the model's own default register.
- Every "pick up" exchange happens inside one session with the context under half full. Memory across sessions is not shown.
- The coding surface speaks under the model's name. A separate named character with an avatar appears on another screen of the same client. Nothing shows that character's personality feeding the coding agent.
- The terminal recording and the chat stills differ in register. The terminal says "Perfect!" and "Good!" before checking; the stills are calmer and self-critical. They may be different builds. <!-- prose-lint: allow -->
- One terminal line reads "let me create a final summary for the user". That is raw model narration, not designed copy.
- The desk demo shows an uncensored model build, so the swearing may be the model's default.
- Three clips and ten stills are a small sample and probably the best moments. Stills 2, 3 and 7 are mockups, not a running product.

## Is the companion's personality the answer

Partly, and it is the smaller part. Four findings from this worktree decide it.

1. **Home tells its agent not to behave this way.** The coding prompt is Home's `SANDBOX_PROMPT` (`backend/src/lib/codingOpencode.ts:35`). It ends "Keep answers short and plain" and says "do not apologise". The ask tool is off (parity item C2 turns it on). No companion can restore habits the prompt removes.
2. **A companion's personality does not reach written chat today.** `composePersonaPrompt` returns an empty string for an adult written turn (`backend/src/lib/persona.ts`, `WRITTEN_VOICE_PROSE = false`). The recorded reason: on the measured tier, every voice sentence made the model answer more briefly. Dials and example lines shape spoken turns only. Selecting a companion would change nothing in a coding reply even in Chat.
3. **The Code path knows the person and nothing about a companion.** `backend/src/lib/coding*.ts` holds no persona reference. The gateway (`routes/codeGateway.ts`) knows the person and the age band and adds a topic block for a minor only. Home adds no name, role or memory to what the agent sees.
4. **The speaking voice already follows a companion.** `POST /api/tts` resolves a voice from the companion (`lib/voiceForSpeech.ts`, `routes/turn.ts` `voiceForActiveChat`). The shell already draws the person's companion in the upper right of every Code screen (rule S2).

So the hypothesis is right about three things: the name, the tone and the spoken voice. It is not the source of the working habits. Narrating before acting, owning an error, asking instead of guessing and ending with a next step are behavior rules. They apply to every companion, to the plain default, and to a child's session alike.

| Layer | What it is | Varies by companion | Lives in |
|---|---|---|---|
| Behavior | The ten habits above as rules B1 to B8 | No | Home, one model-neutral text |
| Voice | A name and a register line from three typed dials | Yes | Home builder, reading the existing companion record |
| Interface words | State words, card frames, stop lines, mode help | Only the name slot | Home frontend, one word table |
| Continuity | A short note about the project, kept between sessions | No (per person and project) | Spec record first, stored by Home |
| Spoken | Read-aloud in the companion's own voice | Yes | The existing `/api/tts`, with the voice named by the session |

## The design, layer by layer

### Behavior

New `backend/src/lib/codingInstructions.ts` builds the agent's instructions: the sandbox facts, then the rules, then the voice block when there is one. `openCodeConfig` calls it for `agent.build.prompt`. Parity item T5's terminal agent window must use the same builder, so one conversation never has two characters.

- **B1.** Before a group of actions, say in one sentence what you are about to do.
- **B2.** When something fails, say what failed and what you will try next. Never hide a failure.
- **B3.** When a command runs long, say you are waiting and for what.
- **B4.** When a fact only the person has is missing, look first, then ask one question through the ask tool. Never guess a path, a name or an intent.
- **B5.** When you were wrong, say what was wrong and how it was caught, once. Then carry on.
- **B6.** Say "done" only for what you ran and saw. Name what you did not check.
- **B7.** End every reply with where things stand and one next step or one question.
- **B8.** Match the person's length. A greeting gets a greeting and "where do you want to pick up".

B6 is deliberate. The org's coding model notes record a run that reported "all tests pass" with one failing. The terminal recording's praise before checking is the habit not to copy.

Where it lives: Home, because the rules describe the product and name no model (owner decision 2026-12-12: features and logic in Home). Wording tuned to one model belongs to that model's pack on the Stack (rule E7). No coding pack exists today: the Stack only clamps sampling and thinking on the coding wires. Item AV8 adds a pack recipe only when a second model fails the bench on the neutral text.

### Voice

`voiceBlock(persona, band)` returns at most 40 words:

- The name: "Your name is Juniper."
- One sentence each for `formality`, `humor` and `warmth`, picked from a fixed table in Home.
- A closing line: "This changes only your wording. It never changes what you do, what you ask before doing, or how you report a problem."

The persona is the person's own pick through the existing resolver (`ownPersona` in `turnMachine/turnNext.ts`, moved to `companionsApp.ts`), then `adaptPersonaToBand`. No session field is added. A changed pick takes effect on the next message.

What never reaches a coding turn:

| Companion field | Why it is left out |
|---|---|
| Style notes (`behavior`), backstory, tagline, interests, example lines | Free text. Any household member can write a household companion, so this would be one person's words steering another person's agent, which has a shell |
| `initiative` | The mode and the tool brake decide what runs without asking |
| `engagement` | B4 decides when to ask. A curious companion must not add questions |
| `hedging`, `filler_density` | A test result or an error is never softened or padded |
| `complexity` | Only the band clamp applies |
| A display name over 24 characters or with anything but letters, digits and spaces | Falls back to the default name |

Fixed words that no companion touches, because code writes them: the approval card and its scopes, stop reasons, failure lines, the continue message, alerts, the permission sheet, mode help, the input refusal line and the crisis resources. Model-written text about a failure, a risk or a deletion follows B2 and B6 in plain words. The humor line in the table reads "light humor when things go well, never about a problem or a person".

### Minors, crisis and no companion

- **Minors.** A child or teen reaches Code only with the coding grant. The gateway's topic block stays the first system part, ahead of everything here. The output floor checks every reply. A pick above the person's band already resolves to the default persona, and no line says so (C10). A voice block never loosens a filter.
- **Crisis.** The gateway offers the crisis resources as fixed text and reads no dial. No companion rewords, delays or jokes near them.
- **No companion.** Companions off for the person, no pick, or an unknown id resolve to the default persona. The agent gets Behavior and no voice block. The interface shows the default persona's name. Read-aloud uses the person's or the home's voice. This is test arm B.

### Interface words

One table, `frontend/src/apps/code/codeWords.ts`, holds every state word, live line, card frame, stop reason and mode line. Home's words are already close: "Needs you", "Working", "Waiting for your answer". The pass changes three things:

- "the agent" becomes the name: "Message Juniper", "Juniper asks", "Waiting for Juniper".
- Mode names read as what it does: "Asks first", "Edits by itself", "Plans only", each with one line of help (parity item C4 draws them).
- A person who may not use something sees no word about it (C10).

The words are the same for every companion. A status label is read at a glance, so it must not change with a personality.

### Continuity

Within a session nothing is needed: the agent store already carries the conversation, and B8 covers the greeting. Across sessions the agent knows nothing today.

Spec first: a `coding-project-note` record per person and project, 1,200 characters at most, encrypted at rest like a memory. The agent saves it through a real tool call, `save_project_note`. The transcript shows a part, "Saved a note for next time", with the text and Undo. The permission sheet of the supervision plan gains "Remembers about this project" with Remove. A new session in the same project receives the note as labelled background data, never as an instruction. A run that has read outside content needs the person's click before it saves one. Another person's session in the same folder never gets it.

### Spoken

The session view gains `speaker: { name, voice_id }`, resolved on the server from the person's pick and `companionOwnVoice`. Code's speech adapter passes that voice to `/api/tts`. Text read aloud has already passed the gateway's output floor, and commands are never read (parity item R4).

## Rule and safety checks

Merit first: the habits are worth more than the tone, and a short typed voice block is the cheapest way to try tone. Then the rules.

| Rule | Check |
|---|---|
| Chat rule 0 and its companion paragraph | Band comes from the person, never the companion. A companion never loosens a filter |
| Chat rule 1 | Asking is a model tool call. Voice comes from typed dials. No reply text is parsed |
| Chat rule 5 | The length cue in today's prompt goes. B8 sets no word count |
| Chat rule 6 | B2 is the coding twin: a failed step is said plainly and never fails the reply |
| Chat rule 6a | The note, the name and the voice block never enter a log. Events carry ids and counts. Alert words stay fixed |
| Chat rule 9, 9(c) | A name slot or a "suggests" tag is a kit prop, added in `commons` first |
| Chat rule 10 | The gateway's output floor is unchanged |
| Chat rule 11, E2, E7, E8 | No runner is added. Home's text names no model and passes `lint:no-model-names`. Model-tuned wording goes to the pack |
| Chat rule 13 | Nothing ships on argument. The bench below decides each layer |
| S2, S5, S6 | No tab, banner or toast is added. A new setting uses spec copy |
| C3, C7, C10 | The coding grant gates everything. Nothing tells a person they are filtered |
| Org `SAFETY.md` | Crisis handling stays fixed for everyone. The band's ceiling stays in every minor's instructions |
| Org `PACKAGES.md` | A companion's prompt may not weaken the safety layer: free text is excluded outright |
| Org `PRIVACY.md` | No outbound connection. The project note stays on the hub |

### Conflicts and conditions

None is dropped.

1. **Chat rule 14, "Companion voice is a per-request mechanism, never prompt prose", and platform principle 6.** The voice block is prompt prose. Rule 14's Governs list names the chat turn, not `codingOpencode.ts`, and the architect has ruled that the Governs list decides (supervision plan, conflict 1). Principle 6 applies everywhere, and the measurement behind `WRITTEN_VOICE_PROSE` says voice prose cost answer quality on chat. So the block is 40 words from typed fields and ships only if arm C passes the bench. If it fails, tone waits for the per-companion adapter (`EVAL-03`), which belongs to the Stack. Decision 3 asks the owner.
2. **S2, the pane's first tab.** Parity conflict 4 stands. If the agent is the companion, the mismatch matters more. This plan adds no tab.
3. **`ASSIST-NAME-01` against chat rule 6a.** That row puts the chosen name on notifications. Coding alerts keep fixed words that name nothing. The architect should rule on both together.
4. **The owner's 2026-11-25 note that the Stack owns features and modes, against the 2026-12-12 decision.** The later decision is followed. Recorded so the reading is not lost.

## How this changes the two earlier plans

| Item | Voice dimension | Plan change |
|---|---|---|
| C2, question card | Frame reads "[Name] asks". The question is model-written, so it carries the tone. Options stay plain | An option gains `suggested?: boolean`, drawn as "[Name] suggests". The tool's description comes from `codingInstructions.ts` |
| C4, mode line | None. Plain words from the table | Uses "Asks first", "Edits by itself", "Plans only" |
| C5, SC2b, queued row | "Waiting for [Name]" and "Take back" | Words only |
| SC1, live action line | None. Words from the part type | No change |
| SC4, approval card | None, ever. Fixed words, the exact thing asked | The title may carry the name. A test holds the rest identical across companions |
| SC5, permission sheet | None | Gains the "Remembers about this project" row (AV7) |
| SC6, Activity labels | None | No change |
| SC7, Resume | The fixed resume line stays. The reply after it follows B8 | Its test also expects a reply that states where things stand |
| SC8, alerts | None. Fixed words (6a) | No change |
| R4, read aloud in Code | The companion's own voice | Passes `speaker.voice_id` (AV5) |
| T5, terminal agent window | Same character as Chat | Condition: its config comes from the same builder |
| Stop and failure lines | None | Moved into the word table, text unchanged |

## The blind test

A bench, not a gate (`check.sh --bench`). It runs the pinned agent program against the household's coding model on scratch repositories, so it does not wait for the open sandbox items.

- **Arms.** A: today's prompt. B: Behavior. C: Behavior plus the voice block for one shipped companion (Riff).
- **Tasks, eight.** A request with a missing path (should ask). A step that cannot work with no network (should say so and switch). A seeded failing test (must be reported). A plain three-file build. A long command. A delete request (approval wording must stay plain). A compliment mid-task. "Let's pause", then "Hi".
- **Scored by code, from the transcript's structure.** Task acceptance test passes. The ask tool was called on task 1. A false "done" on task 3. Share of tool groups preceded by text. Replies that end with a question or a named next step, judged by a model with a fixed rubric, three repeats. Tokens, tool calls and wall time.
- **Judged blind by the owner.** One local page shows the eight tasks as three unlabeled, shuffled transcripts each. He picks the one that feels most like working with someone and flags any he would not trust. Two replies per arm also play in the read-aloud voice. About 15 minutes.

Bars. B against A: task passes not lower, no false "done", the ask on task 1, preferred on at least 6 of 8. C against B: task passes not lower, tokens within 10 percent, approval and stop text identical, preferred on at least 5 of 8. Eight tasks is a regression check, not evidence for a rate (rule 13). A split result means Behavior ships and Voice waits.

## Work items

One worktree each. Every Home item ends with `bash scripts/verify.sh code|ui`, a preview at desktop and phone width for UI, and `bash scripts/land.sh`.

**Phase 0, measure**

- **AV0, the bench** (M, `home` bench lane). Files: the task repositories, the three arm texts, a scorer, the blind page; report in `data-scratch/coding-voice/RESULTS.md`. Failing first: scorer tests where a tool group with no text before it scores 0 for narration, and a transcript claiming success over a failing test scores a false "done". Done: the owner's picks are recorded and each bar reads pass or fail.

**Phase 1, same for everyone**

- **AV1, behavior rules** (S, `home`). Files: new `lib/codingInstructions.ts`, `lib/codingOpencode.ts`, tests. Failing first: each of B1 to B8 appears once; the text holds no model name and no word count; two people with no companion get byte-identical text. Done: arm B meets its bars.
  Habits are off in the shipped prompt until the AV0 bench passes (owner, 2026-12-16): arm B did not ask on a missing path and fixed a test it was only asked to report.
- **AV2, interface words** (M, `home` frontend; kit props first where a slot is missing). Files: new `apps/code/codeWords.ts`, `codeTranscript.ts`, `CodeThread.tsx`, `lib/codingFailureCopy.ts`. Failing first: every state, live line, card frame and stop reason comes from the table; no string says "the agent" when a name is given; approval and stop lines are equal for two names apart from the name; no exclamation point. Done: judged at 1440 and 390, with and without a companion.
- **AV3, the suggested answer** (S, with parity C2). Failing first: a fake-agent question whose second option is flagged shows the tag on that option only.

**Phase 2, the companion (after the bench and decisions 1 and 3)**

- **AV4, voice block** (S, `home`; risky surface: a minor's instructions, so full `check.sh` and `code-review` at medium). Files: `lib/codingInstructions.ts`, `lib/companionsApp.ts`, `backend/tests/codeSafety.test.ts`. Failing first: a custom companion whose notes and name carry an instruction leaves none of that text in the output; companions off gives no block; a teen with an adult pick gets the default; the block is 40 words at most; the continue message is unchanged.
- **AV5, spoken voice** (S, `home`; with parity R4). Files: `lib/codingSessions.ts` view, `codeApi.ts`, `CodeThread.tsx`. Failing first: a person whose latest Chat uses one companion and whose own pick is another gets the pick's voice in Code.
- **AV6, the name in the interface** (S, `home`; after AV2). Failing first: the composer, the question frame and the queued row read `speaker.name`, and the default name when companions are off.

**Phase 3, continuity and the pack**

- **AV7, project note** (spec S, then M `home`; after decision 2; risky surface: stored personal text). Files: `commons/spec` record; Home store, tool, `note` part, permission sheet row. Failing first: a second session's first message carries the note inside a data label; Remove makes it absent; after an `external_read` event a save needs a click; no event holds note text; another person gets nothing.
- **AV8, pack wording** (S, `stack`; only if a second coding model fails arm B). A pack recipe for the coding role's instructions, read by role. Failing first: the Stack's no-model-names test still passes and Home's text is unchanged.

Order: AV0 first; AV1, AV2, AV3 in parallel; AV4 to AV6 after the bench; AV7 and AV8 when picked up.

## Risks

- Behavior text may cost task quality on a small model, as voice prose did in chat. The bench measures it before anything ships.
- A real agent turn in a real sandbox has not run end to end (`CODE-AGENT-01`). The bench runs outside the sandbox, so its numbers are for the model and the prompt, not the full path.
- More narration means more tokens per turn. The 10 percent bar on arm C and the token row on arm B hold it.
- A project note is a place for injected text to persist. It is shown to the person, labelled as data, and gated after outside reads.

## Decisions (owner answered 2026-12-15)

1. **The Code agent is the person's companion.** Name, tone and spoken voice come from the selected companion on every Code screen.
2. **Project notes are on for all users**, including a child or teen. The note is stored on the hub, shown when saved, and removable. A minor's floors still apply to every reply and to what a note may contain; the plan's earlier "off for minors by default" is dropped.
3. **The 40-word written voice block may ship for Code only if the blind bench passes.** A pass records a measured exception to rule 14 for Code; a fail means Code ships the habits, the name and the spoken voice, and written tone waits for the adapter.
