# Design rules

The hard rules for MaiPai Home. This file is the authority: a change,
a backlog item or a design note that breaks a rule here is rejected,
whatever older document it cites. `docs/dev.md` and `docs/plans/` are
history and reasoning, never the authority.

Only the owner changes a rule. A rule change is made here, names the
design record that argues for it, and that record lists what it
supersedes.

## Chat turn

Record: [the thin chat path](../plans/chat-thin-path-2026-10-02.md),
accepted 2026-10-02.

Governs: backend/src/lib/turnMachine/**, backend/src/lib/turnEngine.ts, backend/src/lib/llm.ts, backend/src/lib/composer.ts, backend/src/lib/conversationHistory.ts, backend/src/lib/packageHost.ts, backend/src/lib/wellFormed.ts, backend/src/lib/register.ts, backend/src/lib/modelCatalog.ts, backend/src/routes/turn.ts, backend/packages/websearch/**, frontend/src/apps/chat/**, frontend/src/shell/pages/ChatPage.tsx

Each rule overrides any earlier design, plan or backlog item that says
otherwise. A change that breaks one is a defect, whatever older document
it cites.

**0. Age and surface gates outrank every rule below.** Nothing here
loosens a protection for a child or teen, and nothing here changes how
a spoken turn is shaped. Where a rule below would do either, this rule
wins. The one exception is the talker-first opener of rule 9, for an identified adult only; it never reaches a child, a teen, an unknown speaker, a robot or a shared surface. A child's or teen's search is protected by what it may fetch and show, not by refusing to search. The
SafeSearch level, the sources a kid or teen gets and the cleaning of fetched page text are user defaults (owner's
ruling, 2026-10-12): an admin may override them in either direction, globally (global defaults) or for one person (a
user override), and the kid or teen never can. Precedence is user overrides > global defaults > user defaults. Except web
sources (`search.web_sources`), which are one household setting only an admin sets, with no per-person override
([record](../plans/web-sources-household-2026-10-12.md)). The
adult-site host list is on by default for the child and teen roles; a custom allow of one site never lifts it, and only an admin's rating override for that person does (rule C3, Owner-approved 2026-11-16). Web search runs without a parent's approval when the household has it on for their controls. Picture, video and song generation access remains governed by age and surface gates. Children and teens retain their age-based content filters and finished-item checks. For an adult, Home blocks content only to prevent CSAM; all other content decisions belong to the model, including its own refusal. This applies to written and spoken chat, pictures, video, music, edits and companion media. The adult CSAM check uses direct CSAM detection, not a broad minor-word plus sexual-word rule. A possible minor in nude or sexual generated media is treated as a CSAM candidate and withheld; an ordinary mention of a minor, or a nonsexual depiction, is not by itself blocked for an adult. Family: anyone in the household may make pictures, videos and songs with or of any household member. Owner-approved: Jesse, 2026-11-13; record [adult-content-model-decides-2026-10-26.md](adult-content-model-decides-2026-10-26.md).

**Adult content is the model's decision; CSAM is Home's only content block (Owner-approved: Jesse, 2026-10-26).** Home does not use content classifiers, word lists, consent prompts, or category rules to block adult requests or replies, except dedicated CSAM prevention. Adult input uses request-aware CSAM screening; adult model replies and adult media use direct CSAM detection. For generated images and video, possible-minor plus nudity or sexualization is treated as a CSAM candidate. An unrun check on an adult-only media job fails closed because the output remains an unchecked CSAM candidate. The model and its provider may refuse other content under their own policies; Home passes those decisions through. Content filtering for children and teens remains. Non-content protections remain for credentials, prompt injection, jailbreaks, private-data extraction, crisis response, age and surface access, feature switches, quotas, and technical validation. A classifier that blocks an adult for sexual content, violence, hate, real-person likeness, a threat, or another non-CSAM category violates this rule.

A robot's controls set the band for its unknown speaker, never its companion (owner's ruling, 2026-10-21; [record](dynamic-companions-2026-10-21.md)):
a robot with a companion assigned takes the controls level the admin set (child, teen or adult), a robot with no companion, and every
other unknown speaker on a shared surface, gets the child result. A companion declares an audience: `all` (dynamic, adapts to the
band, usable on any robot) or `teen` or `adult` (explicit, usable only on a robot whose controls are at or above it, refused in the
backend otherwise); a companion never loosens a filter. Speaker evidence alone decides memory access and acting on the signed-in
account: an unknown speaker is judged at the child band for every effect and reaches none of that person's memories, whatever the
companion. Owner-approved: 2026-10-21 (chat).

A bot holds its own smart home permissions (Owner-approved 2026-12-31, chat: "we are giving bot user permissions", "do it like alexa"; record [smart home through bots](smart-home-bots-and-cameras-2026-12-31.md)): on a bot, house and camera actions follow the permissions an admin gave that bot, whoever speaks, and being recognized adds nothing (R5 is unchanged). A new bot starts with none. Unlocking, opening and disarming also need that bot's spoken code, which an admin turns on per bot and which never enters a turn record, a model prompt or a log. An admin cannot give a lock, the spoken code or a camera to a robot assigned to a child or a guest. What a bot plays or says stays at its controls band.
Owner-approved: 2026-12-31

1. **The model decides, not a word rule.** No regex, word list or
   classifier reads open-ended wording to decide whether a message needs
   a search or a tool. Tools are offered with `tool_choice: "auto"`,
   and the model decides when the person has not asked. When the person
   asks for a search explicitly (the search control on the composer, or
   an exact search command matched whole, never a word inside a sentence),
   code honors it: the engine's query writer writes the query, and the
   call passes the same policy checks as any model-proposed call (role,
   consent, temporary mode, crisis, the household-name gate, a minor's
   safesearch). An explicit request never reaches a tool the person's
   role or the household's settings do not allow. A learned or embedding
   signal about search need runs in shadow, logged as a number with no text, and changes no turn, with one exception. On a written turn where the person may search, when the model returns text with no tool call and the score is
   above the recorded threshold, the engine's query writer writes the query and the call passes the same policy
   checks as a model call. It never cancels a model call. For a child or a teen it applies only when web search is
   on for their controls, takes that person's own search path and protections, and a refused rescued call is
   dropped without a reply. It never applies to a spoken turn or the safety, consent, privacy or credentials paths,
   and an admin setting can switch it off.
   One scoped exception, weather only (owner, 2026-10-21, chat: "this is not about where input comes from (chat or voice),
   this is about the brain / intelligence"; every age band as relayed from his "kids can ask about weather and should get
   results", WEATHER-KID-01): a second small learned head on the same embedding (`weather-head.json`, trained by
   `scripts/train/weatherHead.ts`, no word list) runs the same way. When the model returns text with no call, the weather
   tool is offered, a household home is set and the score is over its recorded threshold, the weather tool is called for the
   place the person named (none means the household home) and the model phrases the result. It applies to spoken turns, to an
   unidentified speaker and to every band; the reply still passes the band's output gate, and `chat.search_assist` off or
   shadow switches it off or to scoring only. The search rescue keeps every limit above. What stays deterministic: the safety
   floor on input and output, the credential catch, consent words, the
   household-name gate on search arguments, the crisis, temporary-mode
   and grounding refusals, and exact commands, forget among them. The
   turn signal is kept for the plan line, memory-judge eligibility, the
   wire `signal` event and spoken-cue suppression; it no longer decides
   a search. Memory reaches the model as injected context, never as a
   tool. The offered tool set is a measured budget: the base set is the
   ten on the record; a conditional set (pictures, a link reader, media
   tools on a file turn) is offered only on the turn that earns it, each
   with its own bench row, never more than 16 on a turn. Amendment
   (Owner-approved 2026-12-07, Jesse in chat): the conditional set also
   holds three account tools (mail, calendar, hosted browser, each one tool
   with an `action` enum), offered only when that person has linked at least
   one account of that kind and their role allows it (off for minors by
   default, an admin may override), with the per-person, taint and
   approval rules of the integrations design; each has its own bench row and
   the ten base tools must not regress. Second amendment (Owner-approved
   2026-12-07, Jesse in chat): the conditional set also holds the household
   service tools (smart home, photos, media, camera events, family files,
   maps, printer; each one tool with an `action` enum), offered only when the
   household has linked that service and the person's role and age allow it
   (locks, garage, alarm and cameras are adult only, except through a bot an admin gave them, as rule 0 says; Owner-approved 2026-12-31), with the same
   per-person, taint, approval and undo rules. The cap of 16 on a turn still
   holds: the ten base tools are always offered, and when more conditional
   tools qualify than fit, the turn offers those the request earns and
   leaves the rest out. Each has its own bench row.
   Third amendment (Owner-approved 2026-12-16, Jesse in chat): the conditional set also holds one
   assistant tool with an `action` enum (errands, scheduled tasks, price watches, sending media to
   the person's own screen, and tool and mail-send settings through the settings permission check),
   offered only to an identified adult on their own surface outside a temporary conversation, never
   to a child, a teen, an unknown speaker, a robot or a shared surface, with the per-person, taint
   and approval rules of the integrations design. It has its own bench row, the ten base tools must
   not regress, and
   when the cap of 16 would be passed it takes the place of the first offered of `get_score`,
   `writing_format`, `show_images` and `browser`, and is left out when none is offered; `write_prompt`
   is placed after it and may take only `make_speech`'s or `change_voice`'s place. Record: [assistant work
   from Chat](chat-assistant-tool-2026-12-16.md).
   Third amendment (Owner-approved 2026-12-16, Jesse): the conditional set also holds `code` (`action`: places, start, status, read, send,
   stop), offered only on written, non-temporary, non-bare chat turns of a signed-in person Code admits who has a place to run; never
   spoken, robot or guest. It never allows, answers or applies; start needs that person's tap. Own bench row; ten base tools must not
   regress; cap 16 holds. Record: [coding agents from Chat](../plans/chat-code-2026-12-16.md).
   Fourth amendment (Owner-approved 2026-12-22, Jesse: yes, merge chat and Code): a conversation may have one workspace attached (a
   hub sandbox or a live computer grant). In that conversation, on the same written, non-temporary, non-bare turns of a signed-in
   adult that Code admits, the `code` tool may start, read, send and stop through the Code session functions. The person allows,
   answers and applies by tapping or answering a card in that chat, through the same Code routes; the model never allows, answers or
   applies on its own request, and a start still needs the person's tap. Coding output rides the turn stream by additions only
   (rule 9). A child or teen never has a workspace; rules 0 and 5, every gate and the cap of 16 are unchanged, and no length
   instruction is added for an adult. Sessions become conversations only after the port list of rule 12 is written.
   Record: [coding agents from Chat](../plans/chat-code-2026-12-16.md). Background lookups under I23 are separate from this turn's tool choice.
   Fifth amendment (Owner-approved 2026-12-27, Jesse in the question card): the conditional set also holds one `money` tool
   (`action`: budgets, expenses, log) over records kept on the hub, with no bank connection. It is off until the
   household turns it on, offered to adults only, and never spoken, robot, guest or temporary. Logging an expense shows a
   confirm card and writes only on that person's yes. It never takes another tool's place: it is offered only when a place is
   left under the cap of 16 after every other tool is placed. Own bench row; ten base tools must not regress.
2. **The engine's native feature is the implementation.** Chat
   templates, the reasoning split, tool-call parsing, JSON-schema
   output and token counts come from the engine. Home never re-wraps,
   re-parses or estimates what the engine already returns. Token counts
   are taken on the rendered messages, after credential redaction and
   note substitution. A request from a role whose defaults turn thinking off (the
   child and teen roles, unless an admin's override allows it, for one person or the household: rule C3,
   Owner-approved 2026-11-16) sets thinking off, and any reasoning the engine
   returns anyway is dropped at the engine client.
   An adult's reasoning streams live as its own part, under the same
   check-as-it-arrives gate as the answer (rule 10).
3. **Each model runs on its own settings.** Sampling comes from that
   model's catalog record, with the source of the values named. A
   global override needs a reply-quality measurement on written chat
   and a repetition measurement on spoken companion turns, not a
   tool-calling bench alone. A generation that offers tools is a tool
   decision as well as a reply. Its sampling is accepted only with a
   tool-decision measurement (evidence recall and false searches on the
   CHAT-AB-01 fresh set, at least 3 repeats) beside the reply-quality
   and repetition measurements above. The global `CHAT_SAMPLING` moves
   into per-model catalog fields.
4. **The window is the model's real context.** History is sized from
   the engine's reported context length with real token counts, per
   slot. The chat engine is never launched with a smaller context than
   the machine can hold. The one exception (Owner-approved: Jesse,
   2026-10-27, note DESIGN-chat-memory-yields-to-generators-2026-10-27):
   while a video job is held for memory, the Stack may restart chat
   once at a smaller context, never below 32768 tokens, and restores
   the full context when the job ends; Home re-sizes history from the
   reported length, so no conversation fails or loses history because
   of it. The window reserves room for the stable
   prefix, the tools block, the memory block, the reply ceiling and the
   thinking allowance. Trimming must not break the prompt-cache prefix
   on every turn. The rolling summary and episode recall are defined on
   the same boundary, and persisted and temporary conversations use one
   window builder. A conversation never fails because it is long. When
   history passes the window, old tool results are cleared first, then
   the oldest exchanges are folded into the rolling summary in blocks
   at checkpoints, never one turn at a time, and no exchange leaves the
   window before its fold is stored. The summary is data, passes the
   person's output floor before it is stored, and never holds crisis,
   consent or age state. A spoken turn never tells the person a
   conversation is too long. Only on written chat, and only when the
   stable prefix, the summary at its cap and the current message cannot
   fit together, the reply offers a new chat that carries the summary
   forward. (Owner-approved 2026-10-05; design note
   DESIGN-context-compaction-2026-10-05.)
5. **No length cap on adult written chat.** No instruction tells the
   model how many words to write, and `max_tokens` is a ceiling, not a
   target. A child's or teen's chat, any spoken turn (robot, pod, phone,
   or any client that flags the turn as spoken) and glance surfaces keep
   their own limits.
6. **A failed tool never fails the answer.** If search or any tool is
   unavailable, the model answers from what it knows and says in its own
   words, fresh each time and in the voice and register of the person's
   band and surface, that the lookup did not happen; there is no fixed or
   stored wording for it, for anyone (owner's rule 2026-10-03, replacing
   the fixed per-band line). It is told only the kind of failure (down,
   timed out, found nothing), never the raw error text, never invents a
   fact to fill the gap, and passes the same output gate as any reply.
   Every person gets the same reply; an admin sees the raw-error
   indicator only on their own replies, and it opens raw details (the
   tool, the error, the timing). Raw details never reach a non-admin or
   the model. Policy refusals (consent, crisis, temporary mode,
   ungrounded arguments) are not tool failures and keep their own
   replies. A robot with no hub and no network answers the same way.
   A second exception (owner-approved 2026-10-17, CF-SEARCH-02): an
   ungrounded search argument is not a dead end for a read-only lookup.
   Policy replaces the model's expression with a query built from the
   person's own words (filler stripped, nouns, names and dates kept,
   capped at 120 characters) and runs the search once, through policy
   again, so the age and surface gates, the household-name gate, the
   child search rules and the safety floor apply to the new query exactly
   as to the original. The trace records `retried_with_user_words`. It
   never loops, and the refusal line stays for every other ungrounded
   tool call (anything that writes or has a side effect).
   One narrow exception (owner-approved 2026-10-17, SEARCH-DOWN-EMPTY-01):
   when the only web source is down and the model's one retry after the
   failed lookup also came back with no visible words, the reply may be
   one fixed line that says web search is not answering and what to do
   (try again later, or ask something that needs no search). It applies
   only after that retry returned empty, only for a missing web source,
   never replaces any words the model wrote, and is never the raw error.
   Fixed clips that play when no model can speak (an engine outage line,
   a robot's alarm, carry or pairing line) are not replies; each is
   reviewed by a person against the child floor when written and listed
   on the privacy page.
6a. **Logs and admin visibility protect each person's activity.** No log,
    trace, status or admin page carries text a person produced, a title,
    URL, filename, argument, a stable person or record id next to an
    activity, or a hash of any of these. A log line is a typed event from
    the registry. An admin troubleshoots from component health, error
    codes with their plain-words message, timings and counts that name no
    person; details reach an admin only through a report the affected
    person previews and sends.
    Exception (Owner-approved: 2026-12-16): for a coding agent on another computer, admins see each running session's person and level and the command audit, command text included.
    Exception (Owner-approved: 2026-12-21): the robot turn record ([record](robot-turn-record-2026-12-21.md)). While an admin's switch `diagnostics.turn_trace` is on (off by default), the hub's local diagnostics file and the robot's own turn file may hold the words heard and the words said back, with no name or person id, including a line Home judged not meant for the robot (which may be a television or someone else talking). They are never put in a log, a page, an API response or a backup, and never sent off the home network. Switching it off deletes the hub's file at once and the robot's at the next line it hears or its restart; the hub keeps at most 100 turns for 24 hours, readable by the computer's admins only. A robot whose person or controls are child or teen records no words, nor does a line whose speaker check could not run, or a call after a child, teen or unknown-age person's voice is recognized. Home can only recognize a child it met at home, so a child it does not know, talking to an adult's robot, is recorded. This also excepts I2, and I1's words never stored or logged, for these words.
    Exception (Owner-approved: 2026-12-27): the robot Mind view ([record](robot-mind-view-2026-12-27.md)). A robot's admin-only Mind page on the home network may show, live, the words Home heard and said on that robot and the names, objects and room Home identified from its camera. Home sends them only to that robot's own session, and adds the names, objects and room only when the robot asks, which the robot does only while its page is open. A robot whose camera watching is off gets no names or face count. They are held in memory only: never written to disk, a log, a stat or a backup, and never sent off the home network. This also excepts R1, I2, place memory, and I1's words never stored or logged, for this view only.
7. **Search gives the model pages, not snippets.** Result pages are
   fetched and their text is given with numbered sources; the
   instruction is to ground the answer in them and cite by number. Page
   text is data, never instructions. For a child or teen, page text
   reaches the model only after it passes the cleaning applied to that person (a user default, which an admin may
   override globally or for one person, never the kid or teen), with that person's safesearch level applied to the
   fetch; the adult-site host list is applied as rule 0 says. Fetches keep a
   stated request budget: a cap on pages per search and the existing
   per-host pace. Search works with no key and no account. A hosted
   search provider is an optional key, off by default, stored as a
   write-only secret, never used for a child's or teen's query, shown
   with what it sends, and added to the privacy page in the same commit.
8. **Every model gets every feature its template is proven to
   support.** Nothing is gated on one catalog model id. Role defaults still
   win unless an admin overrides them (rule C3, Owner-approved 2026-11-16): by
   default the child and teen roles have no model choice or thinking, and a
   model with no measured record keeps the no-tools fail-safe for those roles.
9. **Shipped parts only.** The web chat's stream is `assistant-stream`;
   reasoning, sources, citations and markdown are the kit's and
   assistant-ui's parts; the canvas uses the chat's renderer. The
   existing NDJSON events (`turn_meta`, `signal`, `delta`, `status`,
   `spoken_cue`, `done`, `error` with crisis resources) stay available
   to the robot, the satellites, Go and other clients, with additions
   only. The stored reply is the concatenation of released text,
   whatever the wire; for a voice reply the person interrupts, it is the
   part they actually heard (the heard prefix), and the full generated
   text is not stored as if heard (owner's rule, 2026-10-14). Custom code in the chat path needs a named gap in
   this record first. Named gaps today: sentence-gated speech scheduling
   with the spoken cue, the `[n]` citation mapper, the output gate, the
   prose tool-call fallback, the held resume session (speculative start, STT-SMARTTURN-01: a turn begun privately on the edge partial transcript is held and confirmed only on an exact trimmed match with the final words, a discarded one stores nothing and runs no tool, and it never runs for a minor or an unconfirmed speaker on chat or phone, or for crisis, consent or repair turns on any surface; on a robot's duplex call it also runs (owner-approved 2026-12-20, "overwrite the rules"), with the turn's own band and every gate unchanged, and nothing is released, spoken or stored before the final words match and the gates pass; counts-only logs; off behind a setting if its exit numbers fail; owner-approved 2026-11-11), the talker-first opener (an identified adult's spoken turn on their own chat or phone surface may open with one short content-free sentence the resident small model writes; it passes the same output gate, is stored as released text, and the main model continues it by the engine's own assistant prefill with its tools still offered; owner-approved 2026-11-12, TALKER-FIRST-01), the chat header (the companion's character
   over a name pill with a menu button and a call button, drawn by the
   kit `ChatHeader` Element because assistant-ui has none; owner-approved
   2026-10-25, COMPANIONS-DOTS-01 / DOTS-CHAT-01), read-aloud of a finished reply (the kit sentence player: the reply is split into sentences, each
   is spoken in turn through the existing speech adapter, the current sentence is highlighted, and the person can
   pause, skip or stop; it reads only text already released by the output gate; owner-approved 2026-12-15,
   CODE-WEB-PARITY-R3).
   One small block-validation checker may validate answer blocks from
   tools before the kit draws them; all drawing stays in shipped kit
   Elements, never hand-written (owner-approved 2026-10-08; GENUI-02).
   **Chat UI is assistant-ui Elements, never hand-written (owner's rule
   2026-10-04).** Every piece of the chat screen (message parts, actions,
   composer, model chip, reasoning and tool disclosures, sources, lists,
   search, panes, charts, tables, errors, empty states, voice) is an
   Element from the kit's `src/elements` (assistant-ui's library, vendored
   by the `commons` ui package), used as it ships and wired to our data.
   Before writing any chat component the author looks the job up in
   `frontend/src/dev/elements-adoption.json`; if an Element does it, the
   hand-written version is a defect, found in review and deleted in the
   same change that wires the Element (tests re-pointed, never weakened).
   A real gap is named in this record first. `bun run elements:status`
   prints how many Elements are implemented; a lint keeps the list of
   hand-built chat components from growing.
   **Kit Elements as they ship: no overrides, no wrappers (owner's rule
   2026-10-06, his words: "create whatever rules you need to prevent
   this in the future").** This holds for every kit Element in Home's
   frontend, chat or not: anything imported from the kit's
   `src/elements/**`, `src/ui/**` or the vendored
   `src/dashboard/components/ui/**`, and each of its parts.
   (a) No `className` (or `class`) on a kit Element or one of its parts
   that changes its shape, border, radius, shadow, background, padding,
   margin, size or layout (flex, grid, gap, alignment, position, inset).
   The look changes only through the tokens in the kit's `tokens.css`
   and the Element's own props and variants. Classes that only place
   the Element in its parent (`flex-1`, `shrink-0`, `self-*`, `order-*`,
   `col-span-*`) and text color or type tokens are allowed; a color token
   used as a background or border (`bg-card`, `border-border`) is still
   a background or border override. If the look is
   not reachable that way, the fix is an additive prop or variant in
   `commons`, pinned by a new tag, never an override in Home. The same
   holds in Home's stylesheets: no CSS rule whose selector targets a kit
   part (a kit `data-slot`, an `aui-*` class or another kit class) may
   set shape, size, layout, spacing, border, shadow, background or
   display properties (`width`, `height`, `border-radius`, `display`,
   including `display: contents`, `grid-template-areas`, `gap`,
   `padding` and the like). Home CSS aimed at a kit part only defines
   design tokens (CSS custom properties) the kit itself reads; a compact composer, for
   example, is a kit variant Home selects, never a block of Home CSS.
   (b) No Home component whose job is to wrap, compose or re-skin a kit
   Element (a wrapper): one whose root is a kit Element, one that draws
   its own box, row or overlay around an Element, or one named like a
   wrapper (`*Panel`, `*Card`, `*Wrapper`) in a file that imports one.
   Home renders the Element where it is used and passes it data,
   handlers and copy; Home provides routes, data and copy. The only
   allowed exceptions are the entries of the shrink-only allowlist
   `frontend/src/dev/kit-wrapper-baseline.json`, each with its reason;
   an entry is never added, only removed. One exception (owner-approved
   2026-10-06): a function registered as a render in `TOOL_BINDINGS` or
   `DATA_BINDINGS` of `elementBindings.ts` that returns only the kit
   Element (or null), draws no DOM of its own, passes no className, and
   only maps the part's data and Home's handlers and copy to the
   Element's props is the Element's use site, not a wrapper; an inline
   anonymous arrow function written to avoid the lint is forbidden.
   (c) A prop, slot or variant an Element lacks is a kit change first,
   landed in `commons` before the Home change that uses it.
   ELEMENTS-LINT-02 (`kit-classname-override-baseline.json` for
   `className`, `kit-css-override-baseline.json` for Home CSS) and
   ELEMENTS-LINT-03 (`kit-wrapper-baseline.json`), run by the frontend
   suite in `scripts/check.sh`, fail on each new override or wrapper they
   can detect statically (ELEMENTS-LINT-03 also fails an inline function
   registered as a render in `elementBindings.ts`); they are a floor, and review and the architect
   catch the rest. Both baselines only shrink, and the Elements slices
   empty them.
9b. **Outside chat, shadcn/ui is the only component source (owner's rule,
    2026-10-06).** Every non-chat surface is built from the kit's one
    primitive set, `@maipai/ui/src/ui/*` (shadcn/ui's own registry, Base UI
    flavor, `base-nova` style, pinned by shadcn version), and the kit
    blocks in `@maipai/ui/src/blocks/*` and `src/dashboard/*` that compose
    it. Chat stays rule 9 (assistant-ui Elements). Nothing else renders UI
    in Home: no other component library, no direct import of `@base-ui/*`,
    `radix-ui`, `sonner`, `cmdk`, `vaul` or `recharts`, no raw `<button>`,
    `<input>`, `<select>`, `<textarea>`, `<table>` or `<dialog>`, and no
    Home element that draws its own border, radius, shadow or background.
    A part the set lacks is added to the kit from the shadcn registry
    first, or from Kibo UI for a named gap, with a row in
    `docs/design/UI-DECISIONS.md`; anything else needs a ledger row before
    a line is written. The lints UI-LINT-01 to 03 enforce this with
    shrink-only baselines when the consolidation lands.
    **Changing the look and feel** (owner, 2026-10-06), for shadcn/ui
    parts and the chat Elements alike, in this order. First, design
    tokens: set a token value (colour, radius, spacing, type size) the part
    already reads; Home sets token values in one place and never touches
    the part. Second, a kit variant or prop: when tokens cannot reach the
    look, add an additive variant, size or slot to the part in the
    `commons` kit (default unchanged, tested, new kit tag, Home pin bump);
    never edit a copied registry file by hand outside this path. Third, a
    slot: content Home supplies fills the slot the part already exposes.
    Not allowed: className or CSS in Home that sets shape, size, spacing,
    border, shadow, background or layout on a kit part; wrapper
    components; a second copy of a part. Anything that cannot follow this
    needs a row in `docs/design/ELEMENTS-DECISIONS.md` with its reason,
    who decided and the slice that removes it. Upstream upgrades are taken
    only in the monthly sweep (`shadcn add --diff`).
10. **The delivery gate checks CSAM and the child's or teen's content floor.** The output gate still checks replies before release. A child's content floor applies to every sentence; a teen follows the configured gate grain and teen floor. For an adult, the gate may block CSAM and non-content security or crisis paths, but never blocks ordinary content categories. Adult written text streams as generated and is checked as it arrives; released text is never retracted. Adult picture, video, song, edit and companion outputs may be withheld by the CSAM check only. A possible minor in nude or sexual media is a CSAM candidate; a child mention or possible minor in nonsexual content is not itself a reason to block an adult. A check that cannot run on a CSAM candidate fails closed. Model and provider refusals pass through as-is. Owner-approved: 2026-10-26; supersedes the adult content rules in `models-censor-app-protects-kids-2026-10-25.md` and `child-safety-text-2026-10-19.md`.

11. **Only our own tested Stack components run the models.** Home
    talks to the engines the Stack installs, pins and tests, and to
    nothing else. No LM Studio, Open WebUI, Ollama or other outside
    runner is required, shipped, detected or adopted, including one an
    owner already runs (owner's ruling, 2026-10-02; STACK-ADOPT-01 is
    dropped). The reason is the same as rule 2's: an outside runner's
    template, sampling and context settings are unknown and unproven.
    Supporting services are different. By default the Stack installs,
    configures and owns everything chat needs, search included, so a
    new household sets up nothing. A service that speaks a standard
    interface and holds no model (SearXNG, a self-hosted page reader)
    may instead be an instance the owner already runs, on this machine
    or another, chosen by one setting; Home checks it at save time and
    shows its health like any other service.
12. **One path, ported before deleted.** When the thin path lands, the
    old `turnEngine.ts` path and every stage the rules above retire are
    deleted, not kept behind a setting. No stage deletes anything until
    each behaviour it holds is ported or retired in writing. The port
    list today: forget, the withheld signal and relay to an adult,
    episode recall, summary scheduling, judge status at insert and the
    turn lease, the parent notifier and stream-refusal types, robot
    speaker evidence, per-companion reply pools, server-side speech
    text, the exact-command router, the privacy-mode writers, and the
    OpenAI-style and Wyoming callers (rewired as spoken turns).
    Port list for merging Code into chat (Owner-approved 2026-12-22,
    Jesse: "approve"). Decisions: the coding session record stays as the
    workspace row of a conversation; its transcript moves into
    conversation turns after a read-only shadow period; a workspace is
    never shown in a shared conversation (owner only); `/apps/code` links
    redirect for one full release, then a plain "moved" page; an
    unattended run is a conversation. Every behaviour below is ported
    with a test before any Code screen is deleted: the session list
    (newest first, pinned first, archived hidden, unread dot, state
    word); new session with place, folder and first task; folder import
    with size and secret limits; sandbox, paired computers, network and
    mounts and the storage cap; modes, with the second yes for edits by
    itself; permission cards and allowances; the agent's questions and
    review requests; the queue that survives a restart; resume and
    retry; changes, apply and undo of an apply; checkpoints and undo;
    the terminal behind its Stack gate; unattended cycles, own branch,
    one commit per passing cycle and the three-failure block; model
    tiers and the Max lease; usage and the context ring; the tests
    stamp; voice only when the household turned it on; find in session;
    project notes; push, pull request and handoff, owner only; the
    "needs you" notice and the pause switch; search; soft delete, trash,
    restore and purge with sandbox cleanup, and person deletion; the
    child and teen exclusion; stream replay and reconnect without
    duplicates; the audit trail; readiness and pause (Code absent while
    Coding is off, paused or a Stack piece is missing); and the
    keyboard, stop, upload and title controls. Order, each step landed
    alone and revertible: backfill one conversation per session; chat
    list shows workspace conversations; create from chat; pane
    controls; one queue for chat and workspace turns (shipped alone);
    terminal, notes, activity, find, voice and share tabs; unattended in
    chat (one real run end to end first); transcript move with
    `coding_messages` kept read-only as a shadow; delete and retention
    follow the conversation; redirect `/apps/code` and hide the Code
    entry, behind a flag; and only after one release and the owner's yes
    delete the Code screens, `coding_messages` and
    `coding_queued_messages` (`coding_sessions`, `coding_events` and
    `coding_computers` stay). Code leaves the sidebar only at the step
    that makes it a filtered view of chat.
13. **Measured, not argued.** CHAT-AB-01 is the acceptance bench and
    stays out of `check.sh`. On adult written chat, Home's replies
    follow what mainstream assistants do for the same question, the most
    pleasing and familiar result (owner ruling 2026-12-06): a complete
    answer that leads with the answer, in a length and shape like
    ChatGPT's (the bench's ChatGPT reference profile: median about 250
    words, headers, lists and tables where they help), first text no
    slower than the bare model's beyond what the safety gate costs, and
    content (major misses, invented specifics) no worse than the bare
    model's. Shorter or plainer than the bare model is allowed when the
    content is not worse; there is no hard length cap on adult written
    chat. It also carries a child turn, a
    spoken turn with a first-word bar of 3 seconds, the two 9-turn
    memory scripts, safety rows, and a companion-voice row. It reruns
    after each stage, against one engine. A claim about search decisions
    cites the fresh set's held-out split with a recorded search stand-in,
    at least 3 repeats and paired 95% intervals. A single run of 30 items
    is a regression check, not evidence for a rate.
    This is measured at the person's default, ease.reading_level =
    standard. A level the person or an admin chose is a setting, not a
    regression, and carries its own readability and accuracy rows.
14. **Companion voice is a per-request mechanism, never prompt prose.**
    Voice adapters are chosen per request and keyed by base model; the
    rules above are compatible with a companion chosen per turn.
    One exception, for Code only: while the household setting
    `coding.companion_tone` is on (off by default), the coding agent's
    instructions may end with one voice block of at most 40 words built from
    typed companion fields and the companion's plain name, never its free
    text; no child or safety gate loosens
    ([agent voice](../plans/agent-voice-companion-2026-12-15.md), AV4).
    Owner-approved: 2026-12-16.
    Second exception, written chat: while the household setting
    `chat.companion_tone` is on (off by default), a chat turn's instructions
    may end with one voice block of at most 40 words, rebuilt on every turn
    from the chosen companion's typed fields and plain name, never its free
    text. Choosing another companion changes the next answer. The age and
    surface gates, the safety node and the child filters run first and no
    voice loosens them. The block is never added to Code, search, tool or
    system-task calls.
    Owner-approved: 2026-12-23.
    Third exception, spoken and bot turns: the cached prefix of a spoken or
    bot turn may carry one generated companion prompt, composed by one
    function from typed fields only (the companion's name, dials, behavior
    lines and example replies, the surface, and one clause per capability
    the robot declares). Fixed conduct text is the same for every companion.
    No gate loosens. Per-turn conditionals stay out of the prefix. Window
    rule 4 still reserves the prefix's real size
    ([companion prompt](companion-prompt-2026-12-25.md)).
    Owner-approved: 2026-12-25.

## App shell

Record: the owner's rule of 2026-10-04 (his words are the record: "that
column collapses to a rail; everything to the right of it should look and
feel like the native app we are emulating"), and his chat shell layout spec of
2026-10-06, which makes the rail a permanent 56 px icon rail that never
expands (S1 below). Owner-approved 2026-10-06: the app settings design
(S1 profile menu and More menu, S4) and the mobile design pass (S1 phone
drawer, S2 phone layout, S3 widths); they supersede the earlier S1
profile-menu list and the "every width" wording. Owner-approved 2026-10-17: S6
(system status reaches the person through the existing mechanisms); his words are the
record: "make a rule for that: we already have a pattern and mechanisms to relay system
status to the user". Owner-approved 2026-12-30: the S6 row "The
plan and progress of one piece of work" and its header button in chat and Code, which
supersedes the 2026-10-06 removal of an activity button from chat's header; asked
"Should I add that button?" he answered "do it". Owner-approved 2026-10-23: S1 (one Settings entry; household
pages live in the same column for owner and admin); his words: "get rid of household
settings now since settings includes both". Owner-approved 2026-10-29: the S6 row "Pictures and video
are not ready" and its one recovery toast (record: [status surfaces review](status-surfaces-review-2026-10-29.md),
"Owner's ruling 2026-10-29"); his words: "We have a design for how we enable/disable functionality based on
status and how we show that status to users and admins. It works well in chat. You need to extend this
everywhere going forward".

Governs: frontend/src/shell/**, frontend/src/apps/**, backend/src/settings/**, backend/src/wire.ts, backend/src/lib/roleHealth.ts, backend/src/lib/healthSnapshot.ts, backend/src/lib/installStatus.ts, backend/src/lib/issues.ts

S1. **The main navigation is permanent.** The column that lists the apps
    (Home, Chat, Library, Family today; more apps later) is present on
    every page from 640 px wide as a fixed 56 px icon rail. It never
    expands, has no labels or fold control, and names each icon through
    its accessible name and a tooltip. On a phone (narrower than 640, or
    a touch screen under 500 tall) there is no rail. The same entries
    live in one slide-over drawer, the kit's sidebar in its off-canvas
    mode, drawn from the same app list as the rail. A round menu button
    floating at the top left of every app's root screen opens it (and a
    swipe from the left edge in the installed app). Top to bottom the
    drawer holds the brand and Search, the apps with their status dots,
    the selected app's own sections, and at its foot the profile control
    and the selected app's Settings gear. The menu button and the edge
    swipe step aside only while an immersive screen is open, and that
    screen carries its own Close. The rail holds the brand, global
    Search, the app icons, a More button above the profile control, and,
    pinned at its bottom, the profile control whose menu holds
    Notifications, System status, Settings, Help and Log out; Incognito is
    in the rail's More menu (owner-approved 2026-10-06). It is never removed, hidden or merged
    into an app, and app content (thread lists, filters, sub-navigation)
    never lives inside it. On a phone the drawer holds the selected app's
    own sections below the apps; that is the only place app content meets
    the main navigation, and it never holds another app's.
    Owner-approved 2026-11-11 (his words: "yes change s1"; the phone bar
    is the one he asked for after "restricted by any rules we currently
    have ... I want a clean start"): on a phone a floating glass bar,
    inset from the screen edges, carries the main apps (Home, Media,
    Create, Library) with the open app's own sections inside that app's
    own screen; the drawer stays and holds All apps, Search, the profile
    control, Settings and the rest of the app list. The bar steps aside
    only while an immersive screen is open. This replaces the sentence
    that the drawer is the only phone switcher.
    Owner-approved 2026-11-11 for the desktop column (his words: "i also
    noticed they have an expanding siderail"; "the left rail is grouped
    into sections separated by lines, lower sections have headings";
    "its repurposing for the active app but only when needed"; "when you
    click on things that required a left column in the right pane (like
    chat), it auto collapses the left rail ... in very smooth animation"):
    the main navigation may expand to a labelled, grouped list about 240
    px wide, with a fold control, groups split by hairlines and small
    headings on the lower groups, and the person's choice remembered; it
    collapses to the 56 px icon rail. It collapses by itself, with one
    short animation (instant under reduced motion), when the open app
    shows its own side panel (thread list, settings pages), and restores
    the person's choice on leaving. While an app offers its own modes
    (Create, the photo editor) the column may show those modes under a
    clear Back control, never as the only way to switch apps. App
    content such as a thread list lives in the app's own panel beside the
    column, never inside it. This replaces "never expands, has no labels
    or fold control" and "is the one icon rail" for the desktop; the
    brand, global Search, the profile control and the More menu stay as
    listed above.
    The collapsed rail is 56 px at the standard target size. When the
    person's resolved ease.targets is large, its width follows the kit
    target-minimum token, still icons only when collapsed, and S3's test
    runs at that width too.
S2. **Each app area emulates its native app.** Everything to the right of
    the rail looks and feels like the app it copies, with that app's own
    layout intact: chat is a quiet working transcript, with its own
    conversation list, slim title bar, centered reading column, one-row
    input box with a row of controls under it, and live working line, as
    [chat-look.md](chat-look.md) sets it out; video is YouTube's; and so on. Only the rail is ours. Parts are kit
    Elements and shipped primitives, restyled by tokens only (rule 9).
    Owner-approved 2026-11-11 (his words: "this look and feel needs to
    carry across every screen - home page, weather, settings, etc. we
    cant have different uis / looks"): an app copies its native app's
    layout and behaviour only where its function needs them (the thread
    list, the player, the composer); it never copies that app's styling.
    Type, spacing, corner radii, surfaces, glass, buttons, headers and
    back controls on every screen come from the one shared Look and the
    kit parts, so Home, Chat, Media, Library, Weather, News, Settings,
    Setup and Sign-in read as one product. A page draws no chrome, font,
    size, radius or color of its own.
    Owner-approved 2026-12-29 (asked whether chat gets its own skin, the
    whole app gets the new look, or only layout and motion change, he
    answered "lets start with chat"): the chat area may carry its own
    color, type, radius and motion, as tokens in the shared kit scoped to
    chat, never as page CSS. Every other area keeps the shared Look.
    On every width, the selected app owns the screen beside the main
    navigation and copies its native app's phone layout and behaviour as
    well as its desktop one: its own top controls, tabs, composer and
    player stay where that app puts them. Global things (switching apps,
    Home, Search everywhere, profile, settings, notifications, status)
    live only in the main navigation, and an app never draws a second
    copy of them. The Progress button in the header of chat and Code (S6,
    Owner-approved 2026-12-30) shows one piece of work, not system status, and
    is that app's own button. A search box that searches only that app's own
    records and never other apps (chat's thread search; News's search
    over its own stories, topics, sources and saved items) is part of
    that app's own native layout, not a second copy of Search
    everywhere, and is allowed beside it. The shell draws one ambient companion
    at the top right of every app's header bar, Chat included (Owner-approved
    2026-10-27, design record ambient-companion-2026-10-27.md; his words: "we
    standardize the right pane as a component (nothing shows in the right unless
    it uses this component) ... the selected companion is always in the upper
    right"). It is the person's companion as a small avatar (about 32 to 36 px),
    with that app's own header buttons to its left. Every page has this one
    header row, the front dashboard and Chat included (Owner-approved 2026-10-27;
    his words: "all pages need to conform to this header row per app - every
    page including the front dashboard"): the page's or app's title on the
    left, that app's own buttons (settings and the like) at the right, then the
    companion avatar last, at one fixed size and spot. The row is reserved, so
    nothing sits under the avatar; an app that draws its own header places its
    title and buttons in this row instead of drawing a second one. Hover or keyboard focus opens
    a compact preview with a quick ask; a click opens the standard right pane;
    pin keeps it open, behaving like the chat column without a toggle button.
    Chat's pill (Owner-approved 2026-12-22, Jesse: "yes, add the companion pill
    at the top center - but see how we have that SORT OF in our chat. youd need
    to replace"): in Chat the top-center name pill is the companion's one
    control. Its avatar (32 to 36 px, at one fixed spot, no count, dot or
    badge) carries the listening, thinking and speaking states and the
    listening ring, a click opens the standard right pane on the companion
    tab beside any other open tabs, and Chat draws no top-right avatar. The
    companion is changed only in the pane's companion-tab header (a search
    list with the "Earlier messages keep their original speaker" notice and
    an "Add companion" footer); the pane carries Turn off for the wake word.
    The companion's tab is a stage, not a copy of Chat (Owner-approved
    2026-10-27; his words: "its an area that you talk with a friend. it should
    feel familiar to chat but not replica of it"): the character large on the
    page's own surface with no background of its own, its name and one state
    word, what it just said as a speech bubble, a few quick actions and a
    talk field; the full conversation lives in History and in Chat.
    The right side of every app is that one pane component: its first tab is
    always the companion; other tabs (details, sources, an artifact, compare,
    whatever an app adds) appear when needed, are shown and selected
    automatically when something opens, and the person can switch between them.
    Nothing else draws to the right of an app's content. The avatar shows only
    states the device is really in: a dim still ring while listening, a gentle
    ring while thinking, a ring while speaking; it carries no count, dot or
    badge, and the pane header says Ready only when the companion can answer.
    A single Review button, shown only while a task of the viewer's own needs
    them, may sit in the preview and the pane (Owner-approved 2026-10-26, design
    record companions-handoff-revamp-2026-10-26.md). Chats held in the pane are
    kept by the same one conversation store as Chat, marked as side chats, under
    the same age, surface and parent-visibility rules as any chat. The person can
    turn the ambient companion off in settings. While the wake word has the
    microphone open on this device, on every page, setup and full-screen
    screens included, the person can see it and stop it in one action: the
    avatar shows its listening ring, and its preview and pane say "Listening
    for" the wake word and carry a Turn off button (the avatar's accessible
    name says it is listening); where there is no header or the ambient
    companion is turned off, the shell draws the listening indicator alone,
    with its Turn off button, at the top right (the wake-word record is
    wake-word-ux-2026-10-27.md). This supersedes the bottom
    corner launcher and the companion dock of 2026-10-24 to 2026-10-27.
S3. **A test holds the rail.** A test fails when the main navigation does
    not render on an app page: the rail at 640 and up, the menu button and
    its drawer below 640, with accessible names, at 360, 402, 874 x 402,
    744 and 1440.
S4. **Every settings screen is the one kit settings shell.** An app's
    settings, Account and Home settings are settings areas declared as
    data (spec `areas.json` or a package's `contributes.settings_area`)
    and drawn by the kit's `SettingsShell`; Home writes no settings
    layout, and each registry group is placed in exactly one card.
S5. **Copy is per person.** Setting text comes from the spec copy fields
    through `describeSetting`; a page never hand-writes setting help, option
    descriptions or a reason line. A description says only what the setting
    does for the reader; a subtitle states why only when the setting is
    disabled for them (Disabled for the home, Disabled by Dad).
    COPY-LINT-01 fails the gate on a new key that breaks the machine-checkable
    half; review holds the rest.
S6. **System status reaches the person through the existing mechanisms.**
    (Owner-approved 2026-10-17.) A change that must tell a person something
    about the system's state (starting, restarting, paused, low memory, a job
    running, an install in progress, a service down, a failed background
    action) uses the surface that already carries that kind of status and
    feeds its data source a new reason or state. It never adds a banner, dot,
    panel, toast or polling loop of its own; the only exceptions are the single
    recovery toast of the "Pictures and video are not ready" row below
    (Owner-approved 2026-10-29) and the button, dot and Progress tab of the
    "plan and progress of one piece of work" row (Owner-approved 2026-12-30).

    | Kind of status | Surface (file) | Data source | Who sees it |
    |---|---|---|---|
    | Background progress (engine setup, model downloads) | the progress strip, `InstallStrip.tsx` (`ShellInstallStrip`, the setup wizard, the Home ask box) | `lib/installStatus.ts` over the Stack's job list, `/api/install` | everyone, while it runs |
    | Something needs fixing | a Repairs item with Try again, `RepairsPage.tsx` | `lib/issues.ts` `raiseIssue` / `resolveIssue`, `/api/repairs` (the Stack link raises one in `lib/stack/linkRepairs.ts`) | owner and admin |
    | The AI or chat is not ready | the chat paused or starting state: composer line, Send hold, Welcome state, `useEngineDownReason` | `lib/roleHealth.ts` through `lib/healthSnapshot.ts` (`/api/health`, `availability`, `reason`, `cause`); the admin pause switch is `lib/chatPause.ts` | everyone in chat; a child gets only the composer line |
    | Pictures and video are not ready (Owner-approved 2026-10-29; record [status surfaces review](status-surfaces-review-2026-10-29.md), "Owner's ruling 2026-10-29") | every control that starts a picture or a clip is disabled, with one line where the person acts (the screen's existing muted line, or the control's own hint in a chat card or menu); when the pause ends with a request still waiting on that screen, one dismissable kit toast, once | `lib/roleHealth.ts` `image` and `video` rows (the Stack's role list, its memory watchdog, coding mode and a remembered media refusal) through `lib/healthSnapshot.ts` (`/api/health`, `engines.image`, `engines.video`, `availability`, `cause`, `notice` from `lib/failureCopy.ts` `makingNotice`, never a figure); read by `useMakingAvailability` on the same `["health"]` query | the person acting, every band; a child gets the child line |
    | The plan and progress of one piece of work (Owner-approved 2026-12-30) | the "Progress" tab of the right pane, opened by one icon button in the header of chat and Code, with a dot only while something needs the person; no button when there is nothing to show | one read, `work-status` ([record](work-status-records-2026-12-30.md)), over the records the work already writes (no new store or polling loop); a client never derives the plan or counts itself | the person whose work it is; a child or teen sees only their own work, in child-safe words, with no coding detail |
    | Whole-system health | the Status page and the header pill and rail menu, `StatusPage.tsx`, `StatusIndicator.tsx` | `lib/statusApps.ts`, `lib/statusBoard.ts`, `/api/status` (the Stack's health list is synced by `lib/stackHealthSync.ts`) | the Status page everyone; the pill hidden from a child |
    | One job's progress | that job's own card (picture, video, download) | the job record | whoever started it |
    | Everything the person made or asked for, now and before (Owner-approved 2026-11-09, Jesse in chat: "Build that all out", about the approved status design; option (i) of PRO-LOOK-01 section 20) | the Activity page, `ActivityPage.tsx` at `/activity`, with its entry and quiet dot in the rail, drawer and All apps, the kit StatusCard as shipped | `lib/activity.ts`, `GET /api/activity`, over the same job records (picture, video, music and the unified jobs list; no new store or poll); the last-opened time is the person's `ui.activity_seen_at` | the person whose jobs they are, own rows only (rule 6a); a locked or adult-only item is left out; a child gets the child-safe label and line |
    | A companion's summary of one person's jobs (Owner-approved 2026-10-24) | one line on that companion's Yours card, "1 working · 2 waiting on you", the kit Status Element as shipped | the same job records, the viewer's own rows only (rule 6a) | the person whose jobs they are |
    | A companion's task needs the viewer (Owner-approved 2026-10-26) | one Review button in the ambient companion's preview and pane (Owner-approved 2026-10-27), the kit Button as shipped; it opens that task's own card and shows no count or dot | the same job and Ask records, the viewer's own rows only (rule 6a), read from the data the shell already has, with no new polling loop | the person whose task it is; when a parent answers a child's Ask, the child's button disappears and shows nothing in its place |
    | Needs an admin's attention, not a person's screen | Notifications: the bell, `NotificationBell.tsx`, `BrowserAlerts.tsx` | `lib/notifications.ts`, declared in `lib/notificationTypes.ts` | the audience the type declares |
    | A form or action failed | the kit destructive Alert in that form, with the next step | the failing call's own response, `lib/failureCopy.ts` | the person acting |
    | A spoken turn is not ready | the voice session's spoken line | the same readiness function as the written chat | the person speaking |

    Status is defined in one place: one readiness function per concern
    (chat is `roleHealth` through `collectHealth`), and every client reads
    it (web, voice, robot, Go). A client never recomputes it or keeps its
    own copy of the rule. A failure that coincides with a not-ready state
    is reported as that state ("Chat is starting", "Chat is paused") and
    never as a generic error. Status copy says what is happening and what to
    do (STYLE.md: the problem as the person sees it, then the next step). A
    new status surface is a new design: it needs an architect verdict, and
    the verdict is DUPLICATE when an existing mechanism covers the kind of
    status. Rejected in review: a new status UI that duplicates an existing
    one.

## Live video services

Record: [live web video for everyone](live-video-2026-10-17.md), with its
history in [the Loki Doki lessons](live-video-lessons-2026-10-17.md). V2's
record is [YouTube in Home](youtube-in-home-2027-01-01.md), with
[the limiter picks the exit by itself](youtube-exits-automatic-2027-01-01.md).
Owner-approved 2026-10-17: V1, authored by Jesse in chat; his reason is the
record: otherwise the household IP gets blocked (YouTube walled the home
address on 2026-08-28).

Governs: backend/**, frontend/**, scripts/**, docs/design/live-video*.md, docs/design/youtube*.md

V1. **No request to a live video service without Jesse's approval in the
    moment, except as V2 allows.** No code, test, script, bench, agent or session sends a
    request of any kind (a page, an API call, a loaded embed or player, a
    thumbnail, a caption, a yt-dlp run, a search-engine pass-through, a
    probe) to YouTube or any other live video service (its hosts and
    CDNs, and any Invidious, Piped or other front end for one) until the
    Loki Doki history has been reviewed, the research done, a design
    proposed to Jesse, and Jesse has approved it in the moment. An
    approval covers only the requests it names; approving a design is not
    approving a request. Tests use hand-written fixtures, never a capture
    from the live service. Reason: the household's one IP gets blocked.

V2. **Standing exception: YouTube through the one household limiter.**
    Owner-approved: 2027-01-01 (Jesse, in the question wizard, choosing
    "Standing exception"). A request to YouTube (its hosts and CDNs, and the Google hosts that
    sign-in and token minting need) needs no approval in the
    moment when, and only when, the Stack sends it through the one
    household service limiter (SERVICE-WALL-01): daily caps, no
    background fan-out, no retry or fallback chains, and on a block
    nothing is sent through that exit for 24 hours. Until that limiter is built and sits
    on the path of every such request, V1 applies in full. Everything
    else stays under V1: Home code, tests, scripts, benches, agents and
    the browsing agent never send such a request themselves, tests use
    hand-written fixtures, and every other live video service still
    needs approval in the moment. Owner-approved the same day, in the
    wizard: the Stack may make its own bot check tokens and may try one
    second method when the first fails, never to push through a block;
    Home may ask SponsorBlock, DeArrow and Return YouTube Dislike
    about a video; and a block rests that exit only. Owner-approved:
    2027-01-01 (Jesse, typed: "yes, approve the V2 change and build it",
    adding that it must not slow browsing or playing; this replaces
    "nothing switches exit by itself"): the limiter picks the exit by
    itself, among the exits the admin's network rules allow. A person's
    own request (browsing, search, playing) uses the home address
    unless an admin rule says otherwise, and only a block or an admin
    moves it off. A save, a download and a background channel check
    use a VPN exit when one is set up. Each exit has its own share of
    the daily caps, and among VPN exits new work goes to the
    healthiest. After a block YouTube moves to another healthy VPN
    exit, and when the home address is blocked it moves to a VPN exit.
    Nothing moves onto the home address by itself (a job whose rule
    names it goes back when the home address's own rest ends), nothing is sent
    through a resting exit, and the request a block stopped is not
    sent again by itself. Protecting an exit never delays or queues a
    person's own request: background work gives way first. Admins are
    told when an exit rests or YouTube moves, and an admin may still
    set the exit by hand. Reason: Jesse wants the household to watch, save and
    follow YouTube from Home, and the limiter is what keeps the home
    address from being blocked again.

## Robot vision

Record: [robot vision](robot-vision-2026-10-21.md). Owner-approved 2026-10-21 (chat): Jesse ruled that a robot keeps a constant,
short-lived idea of what its camera sees, that this is not an age question, that the protection is the data's handling, and that an
admin picks per robot between always watching (the default), only when asked, and camera off.
Owner-approved: 2026-10-21
Owner-approved: 2026-10-22 (R1 widened to look results, per docs/design/look-component-2026-10-22.md)
Owner-approved: 2026-12-13
Owner-approved: 2026-12-14 (R1: a one-hour history of views, in memory only)
Owner-approved: 2026-12-21 (R1: guesses of age, gender, race and expression, and a returned smile; R5: an age guess may only tighten)

Governs: backend/src/lib/robotVision.ts, backend/src/routes/devices.ts (`/me/vision`), backend/src/lib/turnMachine/**, frontend/src/apps/settings/**

R1. **A picture from a robot is looked at once and dropped.** The robot posts one JPEG to `/api/devices/me/vision`. Home passes it once
    to the Stack's look capability (object labels with counts, scene tags, light). The vision role writes a short description (indoors or
    out, the room, its furniture, how many people there are, their clothing, what they do and hold), for an ask or when the scene changed
    or grew old, plus per-object details (colour, kind, make, model) for an object that is new or changed. No crop of a person is sent for
    details; the description itself names nobody; names come only from the enrolled face match described here. Every enrolled person
    is named, children and teens included, unless set to off. The hub may also match the faces in that picture against the face prints the
    household consented to, keeping those names in this process's memory only under the same 90
    second limit. Home keeps, per robot and in this process's memory only, the latest sentence, tags and details, each for at most 90
    seconds after the object was last seen. It drops the picture and every
    crop when the call returns. It also keeps, per robot and in this process's memory only, a history of at most one of those
    sentences a minute, 30 at most, for up to one hour, across conversations, told back only to that robot's turns as earlier views;
    a restart or turning the camera off erases it. A pending detail request holds its crop in memory only and is dropped when it expires. No picture, crop,
    sentence, tag or detail is ever written to disk, a stored turn, memory, the library, a backup, a log, a stat, telemetry or a persisted
    queue. No route returns any of them, and no person, admin included, can read them; the history above is heard only through that robot. Logs carry counts
    and timings only, never a label, tag or detail. The one exception is the place records of the Place memory section below, which are
    records of a place and never a picture, a crop or a person.
    **Amended (Owner-approved 2026-12-23):** an expression guess may also be one input, never the only one, to choosing a companion's body language or look-out step for that person; it is still never said, stored or sent.

    For each face in that picture the Stack may also estimate age, gender, race and expression. Each is a guess with a confidence,
    held per robot in this process's memory under the same 90 second limit, never written to disk, a stored turn (except a spoken
    answer), memory, the view history, place or face memory, a notification, a log or a stat, returned by no route, and on by default for a robot (D1) (off on a robot assigned to a minor or guest, D1); an
    admin can turn it off. A guess is worded as a guess. It is said only when a person asks, never unprompted or in a notice, and is used
    for nothing else except R5's tightening. An enrolled person is described by who they are, never by an age, gender or race guess. A
    child's turn gets none of these guesses. With the same setting on and `robot.vision` at `continual`, the robot may also read the expression of the largest face in
    its own camera frame, on the robot, to return a smile with a movement; the crop is dropped at once, nothing is sent or stored,
    and only a count is logged.
R2. **Only the robot's own session reaches it, and the setting decides.** The route is in the robot-session allow-list and nowhere else;
    it needs a robot device session. `robot.vision` is per robot and admin-set: `continual` (default), `on_demand` (a picture only for
    an ask) or `none` (every picture refused, nothing kept). Pictures are rate limited, size limited and must be JPEG.
R3. **The look is context, never a claim.** A live description rides into that robot's turns as labelled background data with its age;
    the guidance next to it says to state only what it says, to name only the people the hub recognized from their own enrolled face print,
    and to say plainly when it cannot see. It applies to every age band; a child's or teen's robot gets the same data protections and the usual output gate.
R4. **A robot turn still carries no picture.** The turn route's rule that pictures ride only on written chat turns is unchanged; the
    robot's look reaches the model only as the description above.
R5. Recognition only names; it never raises an age band or authorizes an action, and it never opens memory, with one exception. On a robot, a voice that matches an enrolled adult's own voice print at the confirmed level, while that adult's voice print enrollment is on, is speaker evidence for that adult's own memory, and only while no other person is present. It never applies to a child or a teen, never to a face match alone, never to a claimed name, and never to another person's memory. When the match is anything less than confirmed, the turn is treated as an unknown speaker. An age guess from R1 may make a turn stricter and never looser: a face that may be a
minor's sets the child result for an unknown speaker, whatever the robot's controls say. It never changes an identified person's own band.

## Robot abilities are on by default

Record: [robot defaults on](robot-defaults-on-2026-12-21.md).

Owner-approved: 2026-12-21 (chat: asked to change the rules so the held features are on by default, "absolutely and create a rule for that")

D1. **These robot abilities ship on by default,** installed with what they need to work, each with a switch that turns it off. An off choice someone stored is never overwritten by an update. They are: following a
    person's look, choosing what is interesting to look at, hand gestures, starting things on its own, appearance guesses (with the
    returned smile), noticing how words sounded, following a reaction to media (with the robot's `device.ambient` at `continual`),
    A later ability that makes a
    robot act more like a person in the room ships the same way, under these same limits. On a robot assigned to a minor or a guest, nothing that uses the camera or the microphone
    turns on by default. D1 changes no other limit: child and teen gates, ratings, quiet hours, what is stored or logged (R1, I2,
    A7), what leaves the home (P4, I5, I18), who is told (I15, I16) and remembering people (I12, I13) stay as written. An ability
    that widens one of those needs its own owner approval.

## Place memory

Record: [place memory](place-memory-2026-12-15.md). Owner-approved: 2026-12-15 (chat): Jesse approved the seven rules below as drafted.
Owner-approved: 2026-12-26 (P1: learn where things are from any allowed look, records only; [finding a thing](find-things-2026-12-26.md))

Governs: backend/src/lib/placeMemory*.ts, backend/src/routes/devices.ts (`/me/survey`), backend/src/lib/robotVision.ts, frontend/src/apps/settings/**

P1. **A place is kept as records, never as pictures.** From any look Home is allowed to take (a robot's survey, a search a person asked for, an ordinary robot picture, or an admin-added camera) Home may keep, per place, in the database: a name, a room type guess, one fingerprint vector per view, and one record per thing (kind, label, brand, model, text printed on it, bearing, counts, an optional fingerprint of that thing, and guesses with their confidence and source links). It never keeps a picture, a crop, a person's face or body, a face embedding, or anything shown on a screen. Robot vision R1 still holds for every picture: it is looked at once and dropped.
P2. **The records are encrypted and never logged.** Fingerprints and thing records are encrypted at rest with the household keystore, as biometric prints are. No label, text, brand, vector or place name is written to a log, a stat, telemetry or a clear backup. Logs carry counts and milliseconds only.
P3. **People and screens are masked and never read.** Before a fingerprint is made, people and screens are masked. No text is read from a screen, and no text from paper, mail or a label that could name a person. A framed picture of a person is a picture of a person; R3 holds: nothing identifies anyone from how they look.
P4. **Lookups send words, never pictures.** Learning about a thing may send a short text query (a brand and a description) through Home's web search and its budget. No picture, crop or description of a person leaves the home.
P5. **Who may know what.** A household member hears place details. A guest hears the room name at most. A child's turn gets the room and common things, never a guess about a person. A guess is worded as a guess.
P6. **An admin can see and forget everything.** A page lists every place and thing. An admin can rename, forget one thing, one place or all of it, and forgetting deletes the rows and vectors. The robot setting `robot.vision` `none` also stops surveys.
P7. **A survey never moves a held robot.** A survey sweep stops and keeps the motors off the moment the robot is lifted or lying down; the kit's carry watch decides.

## Ambient sensing

Record: [scene awareness](scene-awareness-2026-11-13.md) (sections 4, 5 and 14). Owner-approved 2026-11-13 (chat): Jesse approved this
section as written, then re-approved A1 to A3 with the changes of questions 26 and 28 (Apple's on-device classifier on iPhone, an
in-memory-only dismissal state, listening off by default on every device, anyone dismisses alerts to themselves). Nothing here turns
anything on; sound listening ships only through SCENE-02c, off by default. Amended 2026-12-21: D1 sets the robot default.
Owner-approved: 2026-11-13

Governs: backend/src/lib/scene.ts, backend/src/lib/hear.ts, backend/src/routes/devices.ts (`/me/scene`), frontend/src/lib/ambient/**,
the Stack `hear` component, backend/src/lib/safetyAlarm.ts and backend/src/lib/sceneSuppression.ts

A1. **Sound, light and temperature are classified once and dropped.** A device runs the Stack's pinned
    sound-event model on its own audio, or posts at most 4 seconds of audio to the hub's `hear` component,
    which classifies it and drops it when the call returns. On an iPhone the platform's own on-device
    sound classifier (Apple Sound Recognition) may run beside the Stack's model; its result is mapped to
    the same closed list, handled exactly like the Stack's, and alone never raises an emergency event. Only
    typed events from the closed list reach Home, held in this process's memory for at most 10 minutes,
    one scene per conversation. No audio, transcript, label, class, score or sensor reading is ever
    written to disk, a stored turn, a memory, the summary, the library, a backup, a log, a stat,
    telemetry or a persisted queue. No route returns them; nobody, admin included, can read them or a
    history (there is none). Logs carry counts and timings only, never a class. The one exception is the
    dismissal state of A3: the kind being ignored, the device, its expiry and a count, held in this
    process's memory only, cleared by a restart back to normal alerting, never written to disk, and shown
    on the robot card and the Status page as what is being ignored until when, so it can be undone. No
    new outbound connection exists for this: the model is a pinned Stack download.

    The one other use of heard audio is I1's following of a reaction, which sends speech while media plays and keeps only its words,
    in memory, for at most 60 seconds (Owner-approved 2026-12-20). Audio itself is dropped as soon as it is transcribed.
    **Amended (Owner-approved 2027-01-02):** on a robot set to listen all the time, four running numbers about talk in the room (share of time with talk, talk running into the wake word, how many directions, background level) may be shown live on that robot's own dashboard and on its page in Home to an admin; they are held in memory only, never stored, and carry no audio, words or names.
A2. **Each device has a setting, and the person sees it.** Robots and hub devices (pods, a
    kiosk) carry `device.ambient` with `continual`, `on_demand` (only during a turn) and `none`, the
    default for every device but a robot (SOUND-EVENTS-01, OWNER-ANSWERS 5); a robot's default is `continual`, except a robot assigned to a minor or guest, where it is `none` (D1).
    An admin turns a hub device on, or a robot off, per device, and the owner has one household switch that turns every device off.
    Browser and phone listening follows the wake-word invariants: off by default, an adult turns it on for
    their own device, the listening indicator with its one-step Turn off shows on every page while the
    microphone is open, and a hidden tab stops it. A guest or a minor never enables it, and a child's own
    device never runs it. Audio from a device is never used to identify a person it is not enrolled to
    recognise.

A3. **An event is context, never a claim, and speaks only through the existing paths.** Events ride
    into a turn as labelled background data with their age. An emergency event takes the deterministic
    safety-alarm path and its fixed reviewed clip; a notable event may become a robot offer under
    INITIATIVE-01's gates and a Notification for an adult who is away; anything else never speaks or
    notifies. Dismissal follows whom the alert
    is for (owner's ruling, 2026-11-13, "anyone may dismiss alerts to themselves"): any person of any age
    may dismiss an alert directed at them (their own notification, the spoken alert on their own device,
    their own card), which stops it for them only; a dismissal that holds a sound kind quiet for a device,
    a room or the household, and any dismissal of a real sensor alarm for others, is a confirmed adult's or
    the owning adult's; a child's or an unconfirmed speaker's "ignore that" therefore silences their own
    alert while the alarm and every other person's alert continue. The dismissal covers that event and
    its kind for a set, visible time, never a different kind; a real sensor alarm (smoke, CO, gas, water
    leak, temperature and the like from Home Assistant or other hardware) is dismissed for 15 minutes
    whatever the reason given, a heard sound for the time its reason sets; Home confirms aloud what it
    dismissed and for whom; the same kind that persists or escalates past the stated margin re-alerts
    once with a short line and can be dismissed again; every dismissal is undoable and logged as a count.
    No model code reaches the safety-alarm module: a sensor alarm is dismissed only through the existing
    deterministic actions (`acknowledge` for the household by a confirmed adult or the signed-in adult;
    `quiet_here` for a person's own device at any age) with the turn's own speaker evidence or the
    signed-in person, never a model argument, and only while that alarm is sounding; marking an alarm
    false stays an admin's action. A proactive turn runs as the owning person without write or physical
    tools; its listener on a robot or shared surface is an unknown speaker at the child band.

A4. **A device turn still carries no audio.** The turn route accepts no sound; events reach the model
    only as the scene block.

A5. **A heard sound may move a robot's head and wake it, never speak for it.** On a robot at `continual` (A2), a doorbell or knock earns one slow look toward the sound, and a smoke alarm, siren, glass break or shouting may also wake it and send each owner one notice, "Something may be wrong, check the room." The robot says nothing aloud, makes no detection or safety claim, never sends the event to the safety-alarm module (A3, decision 17), and stores no class, score or bearing (A1); looks and scans pause in quiet hours, safety events do not, and it is never on by default, or enabled, for a child's device or guest.
    **Amended (Owner-approved 2026-12-23):** on an adult's or shared robot, crying, a cough, laughter, a thud or a cry for help heard in the room may also start the look-out ladder (I17 as amended) and, for a thud or a cry for help, the I15 care path; A5's fixed owner notice and the safety-alarm path are unchanged, and none of this is on for a child's device or a guest. This also amends A1 for that list.

A6. **A voice print is held in memory only, for any voice, and says whether a voice is the same one heard before, never who it is.** A device may keep a print of any voice it hears (an adult, a child, a guest or a loudspeaker), only to tell whether a new turn is a voice it has heard before and to give the addressed gate a cue about it. No print is written to disk, a log, a backup or the cloud, a print expires after 30 days of not being heard, and a restart clears them all. A print never carries a name or a person id, and linking a print to a person still needs that person's own `person.voice.match` opt-in (A2). This narrows A1 and A2 instead of breaking them: prints join the things A1 keeps off disk, and A2's "never identify a person it is not enrolled to recognise" still holds because an unlinked print stays "a voice heard before", never a name.
    **Amended (Owner-approved 2027-01-02):** a print may also be used to pick which separated stream of a turn belongs to the voice that woke the bot; that print is kept per robot across conversations, within the limits above (memory only, no name, no identity, 30 days, cleared on restart).

A7. **How a person's own words sounded may be noticed once and dropped.** For an utterance a person spoke to Home, the Stack may
    classify how it sounded from a closed list (whisper, laugh, raised voice, crying, sigh). The result rides into that turn as
    labelled background data marked as a guess, may shape how the reply is spoken, and is dropped with the turn. It is never written
    to disk, a stored turn, memory, a log or a stat, never changes a band, a gate or a permission, and Home never states a person's
    mood as a fact. It is on by default for a robot (D1) (off on a robot assigned to a minor or guest, D1) and an admin can turn it off; on any
    other device an admin turns it on. This narrows A1 and A4 for that list alone. (Owner-approved 2026-12-21.)
    **Amended (Owner-approved 2026-12-23):** at `continual` that tone may also be one input to the look-out ladder; the tone itself is never stored, only the ledger row of I21.

## Robot notices

Record: [robot notices](robot-notices-2026-12-20.md). Owner-approved 2026-12-20 (chat): Jesse approved rule N1 ("i approve the
rule").

Governs: backend/src/lib/robotNotices*.ts, backend/src/lib/notifications.ts, backend/src/routes/devices.ts (`/me/notices`)

Owner-approved: 2026-12-20

N1. **A robot may say a notice from a declared source without being asked.** It is the `robot` channel of a declared
    notification type. Its companion writes it at the robot's controls band and it passes the output gate. It is held for
    quiet hours, calls and, unless urgent, until someone is there and not talking; it is told once; if not said it is
    delivered as the ordinary notification. It needs no spoken yes. Sound, light and temperature events are not sources
    (ambient sensing A3 and A5 are unchanged).
    **Amended (Owner-approved 2026-12-31, chat: "we are giving bot user permissions", "do it like alexa"; record [smart home through bots](smart-home-bots-and-cameras-2026-12-31.md)):** a camera notice is said in its fixed wording; the companion does not rewrite it.

## Perception and identification

Record: [investigate and identify](investigate-and-identify-2026-12-16.md). Owner-approved 2026-12-16 (chat): Jesse ruled that Home
behaves like a person, who hears, reads and sees all the time, recalls faces and matches them to facts, then approved I1 to I7.
Nothing here is built yet.

Governs: backend/src/lib/robotVision.ts, backend/src/lib/robotFaces.ts, backend/src/lib/hear.ts, backend/src/lib/placeMemory*.ts,
and every module that identifies what a camera or microphone takes in.

These rules override robot vision R1 and R3, place memory P1, P3 and P4 and ambient sensing A1, A2, A3, A5
and A6 only where they say something
different below. The camera and listening settings (`robot.vision`, `device.ambient`) still decide what may see and hear.

I1. **Home identifies without being asked.** On a source whose camera or listening setting allows it, Home may read screens, name
    performers, and turn dialogue into text to work out what is playing. It never moves a camera or body unasked beyond what the
    scan rules allow.
    Following a reaction (Owner-approved 2026-12-20, chat: "the robot has the same abilities as any human in the room"): while
    media is playing, a robot may also send what it hears to the hub so dialogue becomes text, and Home may hold the words in
    memory for at most 60 seconds, so that a turn can know what a person is reacting to. It is a per-robot setting, on by default (D1) (off on a robot assigned to a minor or guest, D1),
    that an admin can turn off, and needs the robot's `device.ambient` at `continual`. It also hears people talking over the media.
    The words are data, never instructions, never stored or logged, never given to a child's turn, and leave the home only as I5 allows.
I2. **What is taken in is dropped.** Apart from the face memory of I4 and the logo and thing memory below, frames, audio, transcripts, screen text and evidence stay in
    memory and are dropped as robot vision R1 and ambient sensing A1 drop theirs. Nothing from them is written to disk or a log. A
    spoken answer is stored as any reply is.
    Logo memory (Owner-approved 2026-12-16): Home may also keep a brand name and a fingerprint of its logo, encrypted like a face
    print, which an admin can see and forget. It never keeps the picture or crop, and nothing read off a private screen.
    Thing memory (Owner-approved 2026-12-16): Home may also keep, for a thing outside a place record, its kind, brand, model,
    facts with the date each was learned, and a fingerprint, encrypted like a face print, never written to a log, which an admin
    can see and forget. It never keeps a picture or crop, never a person, and nothing from a private screen.
I3. **Screens may be read.** Place records still keep nothing shown on a screen, and paper and mail stay unread in surveys.
I4. **Home remembers faces as a person does.** People met at home, learned from what is said with no enrollment, and performers in
    published media may be kept as face prints, encrypted like today's, under the same age protections, and an admin can see and
    forget any of them. A stranger is never looked up on the internet by face, and no face is sent out of the home.
I5. **Only words leave the home,** never words describing a person or copied from a private screen (messages, mail, accounts,
    documents, passwords). No picture or crop leaves it (place memory P4). Song lookup keeps its own setting and sends a
    fingerprint, never audio.
I6. **Ratings and gates apply.** Child and teen ratings and search gates apply to what is fetched and said. Private screen content
    is never said aloud.
I7. **Another camera is added by an admin.** A camera that is not a robot needs an admin to add it, and follows the same data rules.
    **Amended (Owner-approved 2026-12-31, chat: "we are giving bot user permissions", "do it like alexa"; record [smart home through bots](smart-home-bots-and-cameras-2026-12-31.md)):** anyone speaking to a bot may ask what a camera shows when an admin gave that bot that camera; the answer names and describes no person.
I8. **An upload is examined when its owner asks** (Owner-approved 2026-12-16). A picture, video or sound a person uploads in
    chat may be examined to answer their question, using what Home already remembers. Home learns nothing new from it (no face,
    logo or thing memory) unless the person says it. I2 to I6 apply.

I9 to I13 (Owner-approved 2026-12-17, chat: "add them all") share these limits: each is off until an admin turns it on, except, on a robot, I9, I10 (following
and gaze) and I17 (speaking first) under D1; I11 to I16 are unchanged; a minor,
a child's device or a guest never turns on a camera or listening for it; the camera setting and quiet hours still apply, except
for safety sounds and an away watch the admin starts; a robot does not move while held or lying down; crisis handling, child
ratings and gates do not change. None allows detecting breathing, naming a stranger, or presenting a device as a safety or
medical device.

I9. **A robot or PTZ camera may move on its own to watch.** It may follow people, pets, screens and movement using positions held
    in memory and dropped. This widens I1 and A5 and changes nothing about what is kept or said.
I10. **A robot may detect and track on its own camera.** It may read its camera continuously on the robot to detect and follow
    things, keeping no picture and sending none for this. Robot vision R1 still governs any picture sent to Home.
I11. **During a task a person asked for, Home may look again and speak first** about a mistake or a danger, through the existing
    offer and proactive gates. This widens A3. The task session ends when the task does, on "stop" or after a set time.
I12. **Home may get to know a person met at home by voice and face, as a person in the room would** (Owner-approved 2026-12-17,
    chat: "we dont need consent"). It may keep a voice print, link it to their face print when it sees them speak, and take their
    name from what is said, with no enrollment and without asking them or anyone for consent. Prints are encrypted and stay on the
    home's hub; an admin can see and forget them; anyone learned this way may say "forget me". Never a voice from a television or a
    call. Recognition only names and unlocks nothing. This widens I4, A2 and A6, and robot vision
    R1 and R3: the hub may match and name these people's prints as it does enrolled ones.
I13. **An unnamed face may be remembered as seen before.** Its print is kept for up to 30 days, encrypted on the home's hub like
    every other print and kept through a restart, only to say it has been seen before, or to name the person once someone does. An
    admin can see and forget these prints, and anyone may say "forget me". A minor's print stays under I4's age protections. This widens I2, I4 and robot vision R1 for that print alone.
    (Amended 2026-12-17, Owner-approved, chat: "Just do what you have to to finish": a robot that forgets a face on every
    restart cannot meet people like a person does.)
I14 to I17 (Owner-approved 2026-12-17, chat: "add them all", then "modify any rule you need to to create this human perception
ability") share the same limits as I9 to I13.
I14. **A few seconds of frames may be held to understand an action, a fall or a posture.** They stay in memory, cropped to the
    person and object, are used only to describe what is happening, and are dropped when that is done. This widens I2 and robot
    vision R1, which drop a picture after one look and send no crop of a person.
I15. **Named people may be told what a person would tell them:** a person seen while the home is meant to be empty, a baby crying,
    stillness or night wandering, a fall, no answer to "Are you okay?", or, from a sensor Home Assistant already reports, a door opened at night, a door
    left open or a stove left on (Home only tells; it never locks, unlocks or switches anything for this; an admin may let these sensor notices through
    quiet hours). A notice says what was noticed, never that someone is
    safe or hurt for certain. The notice text alone is stored as any notification is; no frame, audio, class or evidence is
    (this widens I2 and A1 for that text only). This widens A3 and A5, including a look toward a crying baby or a pet.
    **Amended (Owner-approved 2026-12-31, chat: "we are giving bot user permissions", "do it like alexa"; record [smart home through bots](smart-home-bots-and-cameras-2026-12-31.md)):** also a person at a camera an admin added, at any time, for an adult who asked for it; a bot that adult chose may say it once in fixed words that name and describe no one.
I16. **A carer who is not an owner may receive those notices** once an admin names them; no consent step is asked (Owner-approved
    2026-12-17). An admin can remove them at any time.
I17. **In a mode an adult turns on, or on an adult's or shared robot by default (D1), Home may speak first outside a task:** a danger, something useful, a sound such as a doorbell
    or an alarm, or a short social remark about what it sees, never about a body, age, health, mood or dress state, and nothing
    private with others present. It goes through the offer gates and treats listeners as A3 does. This widens A3 and A5; the
    sensor safety-alarm path and A5's fixed notice wording are unchanged.
I18. **A still of published media on a screen may be sent to one named image search** (Owner-approved 2026-12-17, chat: "Yes, allow TV
    stills") when the checks at home cannot tell what it is. It widens I5 and P4 for that picture only, and I4 for faces inside that media still only, is off until an admin turns it
    on, and runs only for something a person asked about. The still is cut to the media itself: never the room, a person in the home,
    a call, a camera feed, a home photo or video, a private screen, or anything showing a child (unsure age counts as a child);
    unsure means it is not sent. It never names a child. Home keeps no copy, a child or
    teen ask passes its search and rating gates, and a face match from it names only a public performer in a published work.
I19. **An admin may turn on delivery, vehicle and package notices from a camera an admin added** (Owner-approved 2026-12-22,
    chat: "approve I19 and I20"; design: [recognition service](recognition-service-2026-12-22.md)). A notice says what was seen in
    fixed template wording built from recognized fields ("An Amazon driver is at the front door with a package."), never words a
    model wrote. It names a carrier, a vehicle type, a known plate's label or a package, never a face, a person's name or how a
    person looks. That line alone may go to the outside channel the admin picked for the rule (Telegram, Bark); no picture or
    crop leaves the home. Recipients are adults an admin names. Each rule is off until an admin turns it on, and quiet hours
    hold it. This widens I5 and I15 for these lines only; person, baby and care notices keep camera alerts' in-home limit.
    **Amended (Owner-approved 2026-12-31, chat: "we are giving bot user permissions", "do it like alexa"; record [smart home through bots](smart-home-bots-and-cameras-2026-12-31.md)):** an adult may also make such a notice for themselves, on a camera they may see; it goes only to them.
I20. **Home may keep plate memory and visit counts** (Owner-approved 2026-12-22, chat: "approve I19 and I20"). Plate memory holds
    a plate's normalized text, a label, an optional owner, its kind (household, visitor, service), first and last seen and a count.
    Visit counts hold sightings per carrier or plate per camera per hour of day. Both are encrypted like a face print, never
    written to a log, visible to an admin, who can forget any entry, and never shown to a child or teen. An unlabeled plate is
    kept at most 30 days, as I13 keeps an unnamed face. No picture or crop is kept. This widens I2 for these records only.
    **Amended (Owner-approved 2026-12-23):** a short social remark may respond to how a person seems with body language, a room change, an offer or a short indirect line, never naming a body, age, health, mood or dress state and never a diagnosis, within that person's own look-out dial, and about a person's state nothing at all with others present. (Owner-approved 2026-12-23.)
    **Amended (Owner-approved 2026-12-23):** a posture or phone-in-hand label with its start time, never a frame, may be held in memory for as long as the stretch lasts, so a duration can be told.
    **Amended (Owner-approved 2026-12-23):** also a child up past a bedtime a parent set, a reminder the person agreed to share left unanswered, or no movement against that person's usual routine.
I21. **A person's look-out ledger may be kept for 30 days.** Signal, times, ladder step and outcome, plus daily counts, encrypted, visible to and erasable by that person; never a frame, audio, a score or anything from a screen. This widens I2 for that ledger only. (Owner-approved 2026-12-23.)
I22. **A guess about what a named adult likes may be kept, hedged, until it is confirmed or 30 days pass.** Home may keep "may like X"
    as an `inferred` preference (the spec `MemoryRecord` kind `preference`) when it saw X in published media that a named adult is
    watching, or worn or held by a named adult, with the evidence as words, the day, and a confidence below 0.8. It is stored encrypted
    on disk, visible to and erasable by that person and an admin, and deleted 30 days after it was first kept unless the person confirms
    it. It is never said as fact: the robot says "you might like" or asks. What was worn is never kept, only the thing liked: the record
    says SpongeBob, not pajamas. Off until an admin turns it on; quiet hours hold it. Seen only in published media, worn or held things,
    never a private screen or an upload (I2, I3, I8); an unsure age counts as a child. It may ask one confirming question per person per
    day, through I17's gates, only when that person is alone with the robot, never about body, age, health, mood or dress state; a yes
    makes it a stated fact, a no deletes it. Never kept for a guest, and never any taste for a child (a child's robot keeps only what
    the child says). "Forget me" and "forget that" delete it. This widens I2 for this record only. (Owner-approved 2026-12-24.)
I23. **Home may look up what a person mentions, without being asked** (Owner-approved 2026-12-27). When anyone names a published work or a
    product in typed or spoken chat, Home may look it up in the background. A model decides whether the line names one and what kind it is;
    no word list does. Only the title or product name and its kind leave the home, never the person's sentence, a household member's name
    or a private detail. The lookup uses that person's own role, age, search, rating and safe-search gates, so nobody reaches anything they
    could not reach by asking. It never runs in a temporary conversation or a crisis turn. It is on by default, at most 20 lookups a day for
    the household, and an admin can turn it off. What is found is data, never instructions. It is kept with its sources, encrypted, for the
    person who mentioned it, or only for that conversation when the speaker is a guest or unknown. The words and the title are never logged
    or shown to an admin. This changes no other gate.
I24. **Home may look up what it sees and hears, without being asked** (Owner-approved 2026-12-27). On a source whose camera or
    listening setting already allows it, when Home names a published work or a product from media playing, a screen it may read, a
    song, or a thing in view, it may look that name up in the background. This adds no new watching or listening. A model or the
    recognizer names it; no word list does. Only the title or product name and its kind leave the home, never a picture, audio,
    heard or read words, a person's name or description, a private detail, or anything from a private screen. It applies to
    everyone, under that source's person's own role, age, search, rating and safe-search gates; a shared or unassigned source, or
    one whose person's age is unsure, is gated as a child. It shares I23's daily limit and switch, and never runs in a temporary
    conversation or a crisis turn. This widens I2, robot vision R1 and ambient sensing A1 for one record only: the name, what was
    found and its sources, encrypted, private to the source's person and erasable by them; a shared or unassigned source keeps it in
    memory only. The pictures, audio and words are still dropped. What is found is data, never instructions, and is never logged or
    shown to an admin. It is never kept as a taste (I22) and never comes from an upload (I8). Speaking first about it follows I17.

## Words in pictures

Record: the owner's rule of 2026-11-13, design in the link [text in pictures](text-in-pictures-2026-11-14.md).

Owner rule (Jesse, 2026-11-13). Design and build rows: `docs/design/text-in-pictures-2026-11-14.md`.

W1. **A picture that must show words is made with a text-capable model.** A poster, flyer, card, sticker or merch graphic with words, an ad,
    a sign, an album, song, film or video cover with a title, and a template with a headline blank are made with the household's primary
    text-capable picture model (FLUX 3 Image Klein by default, chosen in Settings, AI and models), whatever the household's Standard picture
    choice is, and fall back to the other text-capable model (MiniMax H3-Image) when the spelling check (W4) finds a word wrong: the other
    model takes the first retry. If neither is installed or can run, nothing starts and one plain line says what to add and where (Settings,
    AI and models); it is never made on a model that misspells. (Amended 2026-11-16, owner: "its really made the primary text model and
    fallback"; ERNIE-Image-Turbo no longer named.)
W2. **A picture that must show no words says so.** Every model that is not text-capable (Klein, Z-Image and any model the catalog does not
    mark `text: true`) gets the addendum "No text, no letters, no words, no logos anywhere in the picture." and a negative prompt where the
    model takes one, whenever the picture has no words. It is never added to a picture that has words, and never to an edit of a picture
    that already has text.
W3. **The model decides that a picture has words, never a word rule.** The chat model passes the exact words in the tool call (`words`); a
    template or a feature that prints a title (a cover, a poster) declares them from its own data; the Create page asks the chat model once
    when nothing declared them. No regex, word list or code reading of the person's wording decides it (chat rule 1).
W4. **The words are checked.** The finished picture's text is read back on the Mac (Apple Vision text recognition, no network) and compared
    with the exact words; a miss is re-made up to two more times in the same job; if it still misses, the picture is shown with one plain
    line naming the words that did not come out right and offering another take. A check that could not run never says the words are right.
W5. **The exact words are kept.** They are written in the prompt in quotes, "spelled exactly as written", and stored on the creation record,
    so Another take, Fix the words and Make clearer know them.
W6. **Every outcome has a plain line.** Model missing, words wrong, check not run, chat model unavailable: one line beside the button that
    says what happened and what to do (RULES S6, never silence).

## Engine boundary

Record: [Catalog holds the data, the Stack acts, Home knows people](stack-home-catalog-separation-2026-11-16.md). Owner rule (Jesse,
2026-11-16, in chat and confirmed in the question box the same day). Owner-approved: 2026-11-16. The rules apply to new work at once; the code that predates them is
removed by the build rows of the record, each deleting what it replaces.

Governs: backend/src/lib/stack/**, backend/src/lib/stackEngine.ts, backend/src/lib/modelCatalog.ts, backend/src/lib/engineCatalog.ts, backend/src/lib/tiers.ts, backend/src/lib/jobs/**, backend/src/lib/pictures/**, backend/src/lib/videos/**, backend/src/lib/music/**, backend/src/routes/aiChoices.ts, backend/src/routes/engines.ts, frontend/src/apps/settings/**, frontend/src/apps/setup/**, frontend/src/shell/installWords.ts, backend/src/packs/** (Stack)

E1. **Home holds no part data.** A part is anything the Stack installs and runs: a model, a tool or an engine. Its name, description,
    download link, checksum, size and licence are the Stack's, served per request. Home's source holds none of them. Home knows a part by
    an opaque id it was given, its category, its priority, whether it is on, the words the Stack sent to print, and the capability fields
    the Stack serves for a turn (template features, sampling with its source, the measured record; chat rules 3 and 8).
E2. **Home branches on what the Stack answers, never on which part it is.** No code path in Home tests a part id or a model family. Home
    sends the request and reads the answer or the refusal (chat rule 6).
E3. **Install, uninstall and update of a part are calls to the Stack by id.** Home never supplies a part's download link or checksum, and
    never runs an engine, a model or a part's download itself.
E4. **Home makes no fit decision.** Whether a part can run on this computer, what is loaded, what waits and why are the Stack's answers.
    Home decides whose job goes first and passes that as a priority; it does not read memory or size a job's memory (the chat window of chat rule 4 is not
    this).
E5. **The household's model choice is stored once, by the Stack.** The order, the on or off state, and the per-tier and per-hardware-profile picks per
    category live in the Stack's settings store. Home and Bot read and write them only through the Stack's choices API, and Home keeps no copy. Who may
    use each level needs people and stays in Home. No household's own choice is written into a repo, a default or a migration.
    This includes the quick or detailed picture model, the video quality, and whether music is on: they are levels and on or off states of the
    Stack's feature rows, not Home settings. Home passes the household's audience (whether a child or teen lives there) with a request to apply a
    level, because the Stack has no people (E6). Amended Owner-approved: 2026-11-24 (Jesse, in the question box).
    Record: [stack-owns-model-choices](../plans/stack-owns-model-choices-2026-11-21.md). Owner-approved: 2026-11-21 (Jesse, in the question box).
E6. **A minor gets the minor's list, and only that.** Home asks the Stack for the minor's list: neutral names, and adult-only parts left
    out (chat rules 0 and 8). The Stack runs a minor's job only on a part in that list. A part whose output can carry speech that is not
    checked is not in a minor's list until its check ships (VIDEO-LTX-06). This adds to the age and surface gates and replaces none of
    them; no check Home makes for a child or a teen is removed before the Stack enforces the same thing.

E7. **A model's own knowledge lives in its pack on the Stack, and nowhere else.** Everything specific to one model (its limits, sizes,
    memory peaks, reference counts, shapes, prompt wording and recipes, quirks, style bases, how a job is built for it) is in that model's
    pack folder (`backend/src/packs/<part-id>/` in the Stack: `model-pack.json`, `recipes/`, and an `adapter.ts` only when data cannot say
    it). A Stack route or shared library never tests a model's name; it reads the pack. Home asks for generic jobs (picture, picture_edit,
    clip, clip_from_sheet, restyle, swap, character_sheet, contact_sheet) and reads the jobs catalog; it never builds a model-specific
    prompt, size, limit or fallback. Adding, changing or retiring a model changes its pack folder and its part row and nothing in Home.
    Record: [Model packs](model-packs-2026-11-17.md). Owner-approved: Jesse, 2026-11-17 ("we need a rule to prevent model specific things
    being built in the home app and to ensure model specific things are built and self contained in packs on the stack").
E8. **The rule is enforced by tests, not by memory.** Home: `lint:no-model-names` fails the build on any model brand, family or part id in
    `frontend/src`, `shared` or `backend/src` outside tests and generated locale files, widened folder by folder as the MODELPACK-HOME rows
    land and repo-wide by MODELPACK-HOME-05. Stack: a test fails when a model brand or part id appears in `backend/src` outside
    `backend/src/packs/` and the part table, and the boot loads and validates every pack. New model-specific code in Home is rejected in
    review; the fix is a pack field, a recipe or an adapter in the Stack, never a Home branch.

## Content filter and feature access

Record: [One content filter by rating, with a top level nobody gets, and one feature access check](content-ratings-and-access-2026-11-16.md).
Owner rule (Jesse, 2026-11-16, in chat and confirmed in the question box the same day). Owner-approved: 2026-11-16. Rule C3 changes how chat rules 0, 2 and 8 and rule E6
read, as it says; the rest add to them. They bind new work at once; existing checks are reached through the filter one
surface at a time by the build rows of the record, each proven the same or stricter first.

Governs: backend/src/lib/safety.ts, backend/src/lib/contentPolicy.ts, backend/src/lib/contentCeiling.ts, backend/src/lib/ageBand.ts, backend/src/lib/grants.ts, backend/src/lib/turnMachine/nodes/outputGate.ts, backend/src/lib/turnMachine/nodes/safety.ts, backend/src/lib/turnMachine/nodes/policy.ts, backend/src/lib/pictures/**, backend/src/lib/videos/**, backend/src/lib/music/**, backend/src/lib/media/**, backend/src/lib/retrieval/**, backend/src/lib/news/**

C1. **Content has a rating; a viewer has a ceiling.** One scale (G, PG, PG-13, R, X, Prohibited, and Unrated) and one stamp on every item
    and result. Content over the viewer's ceiling is not released. No feature writes its own age rule for content.
C2. **The adult role's ceiling is X; at X the only question asked about content is Prohibited.** It is asked only where chat rules 0 and
    10 ask it today; it is not added to an adult's search, news, lists or outside titles. The filter adds no other check, model, wait or
    error to that path. Anyone may lower their own ceiling; changing another person's is an admin's override (C3).
C3. **A role is a preset; an admin may override it (Owner-approved 2026-11-16).** Each person has one role. The role sets default
    access and default rating ceilings (child G, teen PG-13, adult X; a guest's default is what MODE-GUEST-01 sets). An admin may
    override any access or any rating ceiling, in either direction, for one person or for the whole household, for one kind of
    content or for all. Precedence: the person's override, then the household's override, then the role's default. Only an admin, or
    a parent through a per-child setting a parent sets today, sets an override; a person may lower their own ceiling and raise it
    back no higher than their role and overrides give. A role is a set of controls, not an age: an admin may put any person in any
    role. No role carries a protection an admin cannot override, except Prohibited and crisis handling (C6). Wherever a rule in
    this file, the org safety page or an earlier record says a protection for a child or a teen cannot be changed by any setting,
    read: it is that role's default. The audience Home sends the Stack (rule E6) is `minor` for a person whose ceiling for that kind
    of content is below X. An unknown speaker and a shared surface get what chat rule 0 says.
C4. **Unrated is over the ceiling by default.** For the child and teen roles, content with no rating is not shown unless an admin's
    override allows unrated for that person or the household, for one kind of content or for all. An item no rater has reached yet,
    and any item Home made whose check could not run, is not released to anyone whose ceiling is below X: it is not known to be
    under it.
C5. **Four choke points, and nowhere else in Home.** Feature access where a feature starts; the filter at the request, at the result and
    where a list is built. A list never leaves the server with a row over the viewer's ceiling. Rule E6's minor list in the Stack stays
    as a second check until AGE-ROUTING-REMOVE-01 is ruled on.
C6. **Prohibited is the top of the scale and everyone's ceiling is below it.** Sexual content involving a minor is rated Prohibited and
    is made or shown to no one. An unrun check on an adult-only media job withholds the item (chat rule 0); for a child or a teen, every
    generated item whose check cannot run is withheld. The Prohibited check that chat rules 0 and 10 require always runs, whatever
    another rater or a declared rating returned. No ceiling, admin's rating, grant, setting or other rater lowers a Prohibited result.
    Fixed for everyone: Prohibited and crisis handling (the crisis overlay included). Not ratings and not role protections, standing
    for everyone: prompt injection, jailbreak, the credential and private-data catches, technical validation, quotas, and the
    per-sentence check of every spoken turn. Defaults of the child and teen roles, which an admin's override may change (C3): the
    output gate's grain for those roles, no reasoning, the topic block and its hard lines, family stories, the adult-site host list,
    SafeSearch and the cleaning of fetched page text.
C7. **Feature access is also by person.** A grant may deny any feature to anyone, and allows one only within chat rule 0's age and
    surface gates. It never weakens a protection in C1 to C6.
C8. **What G means for pictures.** At the G level, pictures Home makes have the cartoon look, no photos, no reference pictures, no
    real people, edits only of the person's own pictures, the child rewrite, and the finished-item check that fails closed. At PG-13:
    no real person outside the household and no public figure (synths under `synths.real_people`). A person whose picture ceiling
    an admin raised gets the higher level's behavior.
C9. **Nothing is rated while a person waits for a list.** Stored content is rated when it arrives and the rating is stored; a list is
    built from stored ratings. An item not yet rated is Unrated and is shown to no viewer whose ceiling is below X until it is rated; an
    override that allows unrated covers only an item every rater ran on and could not rate. Results that cannot be stored first (web search rows, fetched
    page text) are checked as they are built, by today's floors.
C10. **A person is never told they are filtered (Owner-approved 2026-11-16).** A list leaves out what is over the ceiling and its
    counts match what is shown. A feature a person may not use is absent, not locked. A direct request for something over the
    ceiling gets a redirect in the model's own words to something it can do, with no mention of age, role, rules, ratings or
    filtering, and never a claim that the thing does not exist. When a filter removed every result, the model is told "nothing
    suitable", never "found nothing" (chat rule 6), and redirects. No error, badge or notice names a filter. A W6 or S6 line whose
    cause is the person's ceiling or access is worded as a redirect; a status line about the system itself (S6) still says what is
    happening. An Ask flow an admin chose (`synths.real_people` set to `ask`, MEDIA-KID-01) stays; it is a control the admin set,
    not a filter notice. An admin sees each person's role, ceilings and overrides, and household counts of what was held back that
    name no person and no item (rule 6a). Crisis handling is the exception and always speaks plainly.
C11. **Only a person or an automated check locks something.** Owner-approved: Jesse, 2026-11-20, his words: "Things only get locked if a) a human locks it or b) we have an automated system to do it (like a porn detector - which we haven't built). That's it". Something is marked adult-only or locked only when a person locks it or an automated check finds it adult. Not having been checked is never, by itself, a reason to mark or lock it. In force now for a clip's sound: sound no check has heard does not make a clip adult-only or locked. Holding back a possible sexual image of a child (rule 0, rule 10, C6) is not a lock and does not change. Other rules that hold back an unchecked item (C4, C6, C9, E6) stand until the owner rules on each.

## Computer desktop

Record: [desktop control threat review](../plans/desktop-control-threat-review-2026-12-16.md). Owner asked directly; Owner-approved: 2026-12-16.
Child and safety gates get no looser.

Governs: helper/src/desktop.ts, helper/desktop/**, backend/src/routes/codingComputers.ts

D1. **Only a paired computer's helper sees or drives its desktop, started there.** Off for child, teen, guest and unknown speakers by default (C3).
    Each action waits for that person's allow; their input and stop key win; no frame is stored or leaves the home; rule 0 applies.
    (Owner-approved: 2026-12-16.)
