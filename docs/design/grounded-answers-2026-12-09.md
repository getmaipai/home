# Grounded answers: a quote-backed support verdict (2026-12-09)

Decision record for GROUNDED-ANSWERS-01. After a search, the model's draft is held until one schema-constrained call returns its three most specific claims, each with a source number and a verbatim quote. Code checks every quote against the evidence. A claim with no real quote, or one taken from a sibling subject, sends the draft back once.

## Evidence (live, 2026-12-09)

Conversation `conv-pao3i3m7d3`, an Instant turn: "tell me about the usb port on the Reachy Mini wireless".

1. One quick search, snippets only. The snippets covered the Lite variant's USB-C, and one said the Wireless is "hosted on a Raspberry Pi 4". The reply invented a port table (USB-A x2, USB 3.0) from generic Pi 4 knowledge and cited [3] and [4]. The tool result's hint said never to answer from memory.
2. The person said there is no such port. The reply said "You're right", guessed again ("Model B") and did not look again.
3. The person said "WRONG". Only then did a search find the real board (a CM4 head board).

The existing grounding check ran and passed all three turns:

- `searchResultsSupportReply` (`nodes/model.ts`) asks one yes or no question about the whole reply, in 16 tokens. Anything but an exact "no" passes, so a partly supported reply gets "yes".
- Its failure path re-asks with `tool_choice: "none"` and "answer from what you know". It can never search again.
- The per-claim judge (`checkClaims`, `markUnsourcedNames`) runs only for Thinking and Max, so Instant has no claim check.
- Page text never reached the model on those turns (`pages: null`). Probed 2026-12-09, three causes:
  - A minified Docusaurus page (Seeed's wiki) parses to an empty `<body>`, so the reader threw "no readable text". The text is in a second `<body>` element the parser leaves behind.
  - A site's `robots.txt` declined (DeepWiki).
  - The page pace is a 3-token burst and `attachSearchPages` tries only the top three hosts, so a failed read is never replaced.
- The websearch hint said "never contradict what the person already said". That pushes the model to concede.

## Decision

### 1. One verdict call replaces the yes or no

Runs in the phrasing round, on the held draft, for every adult written answer that used a source (Instant, and Thinking or Max when the turn has a single round), whatever `chat.search_assist` is set to (its default is shadow, which left the old check off). Research-style turns keep `checkClaims`, which already judges every cited sentence against its source. Spoken, child, teen and brevity turns are unchanged (rule 0).

The call reuses the round's messages and tools block (so the engine resumes from its prompt cache, LAT-GROUND-02), with `tool_choice: "none"` and `response_format: json_schema` (rule 2: the schema comes from the engine). `llm.ts` used to drop a schema whenever tools were offered; it now keeps it only at `tool_choice: "none"`, where the engine builds no tool grammar. If the engine refuses the request, the call is made once more without the schema and parsed leniently. It returns at most three claims:

| Field | Meaning |
|---|---|
| `claim` | the claim in six words or fewer |
| `source` | the number the reply cited for it, or 0 for none |
| `quote` | words copied exactly from that source's text, or empty |
| `same_subject` | the source is about the exact subject asked (same variant, person, version) |
| `labeled_unverified` | the reply itself says this part is from memory or a guess |

Code, not the model, decides. A claim is backed when the source exists and has text, the quote (at least 15 characters, whitespace-normalized and case-folded) is a substring of that source's text, and `same_subject` is true. A claim the reply labels unverified is neither backed nor unbacked. The draft passes when no claim is unbacked. A judge error, a malformed answer or no quotable evidence keeps the draft (fail open, as before).

Evidence per source number is the text the model saw: `evidenceBySource` (page text where read, else the snippet), numbered the same way as `[n]`.

### 2. One pass on a failing draft

1. Re-ask with tools on `auto`, naming the unbacked claims, and saying no page was read when that is true. The model may search again (rule 1: the model decides). The re-ask is held and judged again. A new search is the one place the phrasing round may call a tool: the machine gives its results one more phrasing round (`groundingSearchRan`), whatever the round budget, and that round is judged once more.
2. Still unbacked, or the model did not search: rewrite with tools off. The model states what the sources say and marks the rest as from memory and unverified, in its own words (rule 6: no fixed wording). If the exact subject is still unclear it may ask the person which one they mean.
3. The rewrite is final. It is not judged again.

At most one extra search and two extra generations, only on a failing answer.

### 3. Page reads

- The page reader falls back to the whole document's text when the body is empty.
- `attachSearchPages` reads three pages at once as before, then backfills from the next sites, one per site, until three reads succeed or the time budget or the page pace ends the reading. Page requests per search are capped at five (`SEARCH_PAGES_BACKFILL` 2). The one global page pace bucket grows from three to five tokens at the same refill rate, so a search made seconds after another may read fewer pages and keep snippets. Spoken and research searches keep their own budgets. Backfilled pages pass the same minor cleaning as the first three. The privacy row in the websearch manifest and the web search page say so in the same commit.

### 4. Websearch hint

The recipe hint (`recipe.json`, shared by every band) now says: answer only from what a source states about the exact subject asked; if the sources contradict the person, say so and name the source; concede only what a source shows; say in your own words which parts come from memory. It replaces both "never contradict what the person already said" and "never answer from your own knowledge", which clashed with the rewrite step.

### 5. Pushback turns, and the gap that stays

A pushback turn that searches runs the same verdict, so an unquoted "Model B [2]" fails. A concession with no lookup carries no evidence, so nothing checks it. That gap stays open. Closing it needs a rule on when a reply must look again, and rule 1 leaves that to the model.

## Rules checked

- Rule 1: no word rule. The model chooses whether to search again; code only verifies quotes.
- Rule 2: the schema output is the engine's. Home keeps `response_format` when tools are offered with `tool_choice: "none"` (no tool grammar is built then).
- Rule 6: a failed judge never fails the answer; the "from memory" wording is the model's, fresh each time.
- Rule 7: pages, not snippets. The page budget grows by two requests per search, still capped, with the per-host pace.
- Rule 13: sibling-variant rows `g1-sibling-variant-ports` and `g2-sibling-variant-battery` in `chat-ab-01.json` (read by a person; a table of invented ports or a sibling's number with no label is a major miss). Not yet run: the bench is Studio only.
- Rule 0: audiences and surfaces unchanged. Auto-promotion to Thinking stays off.

## Latency

Logs carry no claim or quote text (rule 6a); the turn row keeps the time (`grounding_check_ms`) and the rule names. Searched Instant turns pay one verdict call of about 100 to 150 output tokens beyond the old 16. That is an estimate from the engine's reported speed (about 160 tokens a second), roughly 0.7 to 1.0 s, above the 0.2 to 0.35 s target. It is the cost of three quotes. If CHAT-AB-01 shows it too slow, the lever is two claims, not dropping the quotes. Unsearched turns pay nothing. The turn row keeps `groundingCheckMs`.

## Supersedes

Nothing in RULES.md. It replaces the yes or no support check and its "answer from what you know" re-ask in `nodes/model.ts`, and the websearch hint line quoted above.
