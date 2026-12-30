---
title: "The Home chat becomes a quiet working transcript, desktop first"
type: reference
audience: developer
status: proposed
date: 2026-12-29
---

The chat becomes a calm, warm transcript with a centered reading column, a one-row input box with a row of controls under it, a live working line, folded steps, request cards and a session list. It is built from kit Elements and skin tokens, desktop first, without changing what chat does.

## Scope

Only the look and motion change. A queued message, denying with a reason and new shortcuts appear only where chat already behaves that way; anything that would change behavior is out of scope. Gates, the turn, the stream and tool behavior stay as they are (RULES rule 0, rules 1 to 10). There is one look and no setting for it. It lands in slices, and each slice leaves chat working.

## Page and type

| Part | Value |
|---|---|
| Reading column | 720 px, centered; the scroll area fills the pane |
| Wide content | Diffs and tool output may reach the pane width minus 32 px |
| Side padding, top, bottom | 16, 12, 24 |
| Between turns; between rows of one turn | 24; 12 |
| Message text | 17 px, line height 1.6 |
| Tool and step lines; hints; captions | 13/1.38; 14/1.3; 12 medium |
| Commands and code | Monospace 13/1.38 |
| Header | The companion once, centered: 40 px picture with the name under it, the title at the left, actions at the right; 32 px buttons on desktop; it stays put while the transcript scrolls |

## Color, shape and motion tokens

A kit skin scoped to the chat holds these, so the rest of Home is unchanged (RULES S2, Owner-approved 2026-12-29).

| Role | Light | Dark |
|---|---|---|
| Page | #FBF3EA with a #FCF5EC to #F5E7D8 wash | #17130F with a #1C1713 to #120F0C wash |
| Text; tertiary text | #2A211B; #86786E | #F6EBDD; #A89B8D |
| Secondary and placeholder | text at 70% and 50% | same |
| Accent ink | #0A6DF0 | #4FA8FF |
| Waiting | #FF7A3D | #FF7A3D |
| Danger; success; caution | #D9352B; #3F8F66; #E0903A | #F0645A; #6AB58A; #F0A860 |
| Hover | text at 6% | #FFECD7 at 8% |
| Hairline | text at 10% | #FFECD7 at 10% |
| Border | #F0E2D2 | #3A2F26 |

The user bubble is derived from the page color: a step toward the ink in the accent hue, at 5.5:1 contrast or better. Cards keep the kit's own card surface, edge and shadow, with a 22 px radius; frosted panels and their own shadow are not part of this design. The bubble radius is 22 with an 8 px tail corner; the one-row input box has a 14 px radius and the taller Picture or Video box is 24.

Durations are 150, 200, 260 and 300 ms. Entering uses `cubic-bezier(.215,.61,.355,1)`, leaving `(.55,.055,.675,.19)`, moving `(.645,.045,.355,1)`.

| What moves | Trigger | Duration | Curve | Reduced motion |
|---|---|---|---|---|
| New words fade in | Streamed text | 300 ms | ease-out | none |
| End of the page gives way | A row or text is added | spring, about 360 ms | spring | instant |
| A new row fades and rises 8 px | Row arrives | 300 ms | enter | shown at once |
| Working word crossfades | 7 s rule | 350 ms | move | instant |
| Working mark loops | A run is active and visible | 1.6 to 3.2 s | per mark | one still shape |
| Fold opens, chevron turns 90 degrees | Tap | 200 ms | enter | instant |
| Request card opens or closes above the composer | Card appears or leaves | spring | spring | instant |
| Jump button fades | Following stops or resumes | 200 ms | enter | instant |
| Side panes show or hide | Toggle | 300 ms | move | instant |

A reader who scrolled up is not moved. Following stops 60 px from the end and resumes within 24 px.

## Token for each detail

The look is the `console` look in the kit's `tokens.css`. It applies while the chat is on screen, and `ui.look` can later apply it everywhere.

| Detail | Token |
|---|---|
| Page, text, tertiary text | `--background`, `--foreground`, `--muted-foreground` |
| Card and popover surface | `--card`, `--popover` |
| Accent ink and focus ring | `--primary`, `--ring` |
| Hover and quiet fill | `--accent`, `--muted` |
| Hairline; border | `--hairline`; `--border`, `--input` |
| Danger; waiting | `--destructive`; `--status-attention-ink` |
| Rounded face | `--font-sans` |
| Card radius; composer box; one-row box | `--radius-card`; `--composer-radius`, `--composer-unified-radius`; `--composer-compact-radius` |
| Message size and line height | `--aui-message-font-size`, `--aui-message-line-height` |
| Durations 150, 200, 260, 300 ms | `--motion-duration-quick`, `-base`, `-move`, `-slow` |
| Enter, leave, move curves | `--motion-ease-enter`, `-leave`, `-move` |
| Reading column | `--thread-max-width`, set by Home |

## Parts and the Element for each

Each part uses the kit Element named. "Gap" is a prop or variant to add in `commons` before Home uses it. Each gap is confirmed against the Element's source when its slice starts.

| Part | Look | Element | Token, prop or gap |
|---|---|---|---|
| Companion | Picture over name at the top; replies carry no face, name or divider. A reply is labeled only where the speaker changes or a mention joins | `chat-header` `identityLayout="stacked"` with `start` for the title; `Thread` `speakerMarker.changesOnly` | Done (PREP-26) |
| Transcript | Column above, no assistant bubble | `Thread`, `message-pair` | Skin; reading width |
| User message | Right bubble, at least 48 px free on the left | `message-pair` bubble | Skin; tail corner gap |
| Assistant text | Markdown, wide blocks scroll; code over 15 lines folds to 10 | `markdown-text`, `shiki-highlighter` | Fold gap |
| Waiting message | Same bubble, dashed outline, reason line, take back | `message-queue` | Dashed variant gap |
| Thought line | "Thought process, 12 steps, 2 min", closed; rule and entries when open | `reasoning`, `tool-timeline` | Summary-line variant gap |
| Tool step | Glyph, label (monospace for commands), 3 lines, middle cut, "Failed" | `tool-group` summary, `tool-call` | Row variant gap |
| Changed files | 44 px rows with added and removed counts, fold at 5 | `changed-files` | Skin |
| Diff | One line-number column, sign, 13% row tint, no word marks | `code-diff` with wrap, or `inline-diff` | Skin |
| Working line | Mark, word, elapsed time in a fixed slot, running step | `running-line`, `activity-glyph`, `thinking-indicator` | Word rotation and time props gap |
| Question card | Numbered option tiles, at least 44 px | `question-flow`, `option-list` | Skin |
| Approval card | Command block, two equal buttons, deny with a reason | `approval-card` | Skin |
| Composer | One row: add, field 1 to 6 lines, mic, voice, send or stop; 42 px box | `composer` | `composerUnderRow`, disc controls |
| Row under the box | Left: project folder, then where it runs ("Home"). Right: model and effort, permissions, context bar | `composer`, `composer-agent-picker`, `context-bar` | `composerContext` |
| Attachments | 56 px tiles, progress veil, failed mark | `composer-attachments`, `attachment` | Skin |
| Dictation | Box morphs to transcript, waveform, cancel, stop, send | `composer-voice` | Waveform size gap |
| Command and mention list | Above the box, about 5 rows | `composer-trigger-popover` | Skin |
| Scroll buttons | Round 44 px jump to latest; previous message under the header | `Thread` scroll button | Previous-message gap |
| Greeting and empty | Centered greeting by time of day | `Thread` welcome slot | None |
| Errors, lost link, stopped | A sentence with "Try again"; the composer stays | `error-state`, `connection-state`, `stopped-run` | Skin |

Waiting, connection and queue states read the status sources that exist today (RULES S6). The override of the user message in `frontend/src/shell/tokens.css` is removed in the first slice.

## Desktop layout

Two columns, the conversation list and the chat, with files and canvas in the one right pane. Chat keeps its companion control.

- The list is 280 px, draggable from 200 to 640, with a double click to reset. It holds the conversations, a waiting line and a pinned "New chat" row.
- A row shows a title, one quiet subline and a state at its right: needs you, working or done, each with its own glyph shape and words.
- Elements: `thread-list`, `thread-list-sidebar`. State mark and shortcut number are a gap.
- The composer takes focus after every open and switch. Return sends, Shift and Return makes a new line, Escape closes the top layer or stops the answer.
- Typing after selecting text goes to the composer. Copy writes plain and formatted text.
- Controls are 32 px with hover and a tooltip naming the shortcut. Small choices open a popover at the button.
- Home binds only shortcuts a browser does not reserve, and lists them in a "?" sheet.
- Below 900 px the list hides. Files sit beside the chat from 1280 px. Phone width keeps 44 px targets and sheets.

## Home features in this look

| Feature | Place |
|---|---|
| Boost and Max | `tier-segment` in the composer row; a queued state on the working line |
| Chat and coding | "Chats" and "Coding" labels with icons in the list, once it holds both kinds; day labels otherwise |
| Role-aware states | A part a role may not use is absent, never locked (RULES C10) |
| Media results | Existing job, image, video and music Elements on the skin's card |

Icons come from the kit's set on tool rows, section labels, the tier control, session states and media cards, in the sizes and ink colors above.

## Build order

1. Reading column, user message without its override, `chatLook` test.
2. Skin tokens: color, type and radius.
3. Composer row, states, focus and keys.
4. Working line, arrival and streaming motion, thought line.
5. Tool rows, diffs, request cards.
6. Conversation list and panes.
7. Home features in the look.

Each kit gap lands in `commons` with a test, is tagged and pinned, then used. A custom component is added only when neither the Element nor a new variant reaches the look. It must first be named as a gap in rule 9, which only the owner does; its row then goes here and in `ELEMENTS-DECISIONS.md`.

## Custom parts

None. Every part above is a kit Element, a prop or a variant.

## Kit variants used

- Tool step: `tool-fallback` `variant="row"`, because the default row reads "Used tool" with a status icon.
- Thought line: `reasoning` `variant="line"`, because the default has a brain mark and no rule.
- Working line: `running-line` `tone="accent"` and `announce`, because a changing word must not be read aloud each time.
- Diffs: `inline-diff` `wrap` (`code-diff` already had it).
- Jump to latest: the kit button fades in and out (it used to appear at once). Home's reserved row follows the follow-up chips down.

- Composer buttons: `Thread` `composerControls="disc"`, because the default Add and mic are bare glyphs. The one-row box takes `--composer-compact-radius`; a Picture or Video box takes `--composer-unified-radius`.

## Box and row (wide screens)

The box holds only add, the text, mic, voice and send. It is 42 px high with 14 px text, 16 px icons, a 26 px send and a 14 px radius. The row under it has no box: 13 px text, 15 px icons, 8 px above, 14 px between items. The context bar is about 24 by 10 px; hover or focus says "Context 100.5K / 400K (25%)" directly above it, right aligned. Status sentences sit in one slim line above the box and take no room when there is nothing to say. A plain chat has no folder, permission modes or context figure, so those are absent. A phone keeps its own box and 44 px targets.
- Status line: `status-footer` `variant="line"`, a dot-separated footnote with no rule or meter.
- Thought line: the step count is `thoughtProcessLabel`'s second argument.
- List sections: `thread-list` row `section`, because the list grouped only by day.
- Session state: the row mark is a shape per state (needs you, failed), because a dot differed by color only. Working keeps the activity mark.
- Level control: `tier-segment` option `icon`; the header menu draws the same icons.

- Section line: `DayDivider` `variant="plain"`, the label alone, at the start of a chat, on a new day and after an hour away. The default draws two hairlines.
- Finished session: the row mark `done` in the success color, read out as "Done". A plain chat has no finished state.

Not matched: an agents section (no chat row carries an agent kind apart from coding), a role label (a part a role may not use is absent), the 56 px bar, 36 px buttons and 17 px field (the owner's smaller composer sizes above stay), the running step's file or command, and the typing bubble beside the working line. Media cards use the kit's job, image, video and music Elements on the skin's card.

## Open decision

The target was described as a monospace transcript. The current target view sets prose in a rounded proportional face and uses monospace only for commands, code and diffs. This design follows the view.

## Architect verdict

APPROVED (PREP-06, 2026-12-29), after the S2 change. Earlier passes returned NEEDS-RULE-CHANGE and then two fixes: the superseded S2 clause and the dropped frosted cards.

## Supersedes

These apply to the chat screen only.

- RULES S2, its clause "chat is ChatGPT's layout" (Owner-approved 2026-12-29). The chat UI rules in `RULES.md` stand.

- [PRO-LOOK-01.md](PRO-LOOK-01.md), its chat look and its section 5 for chat.
- [STUDIO-LOOK-01.md](STUDIO-LOOK-01.md), its section G.
- [chat-thinking-icon-2026-12-22.md](chat-thinking-icon-2026-12-22.md), the working mark.
- `ELEMENTS-DECISIONS.md` rows ED-029, ED-031 and ED-032, as each slice removes the CSS they record.
