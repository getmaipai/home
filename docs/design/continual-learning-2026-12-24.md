---
title: "Continual learning: how a MaiPai companion keeps picking up facts without fooling itself"
type: reference
audience: developer
---
# Continual learning: how a MaiPai companion keeps picking up facts without fooling itself

A companion acts on what it senses within seconds: a name, a language or a danger takes effect at once. A belief becomes durable only after independent evidence on separate days. Idle-time consolidation prunes, and people can correct everything. Nothing is built yet.

> **Not available yet.** This is a companion design for MaiPai Home. A bot is one sensor among several, and nothing is built or tested. It builds on the people and sound sources design, which decides who is speaking and what is only playback; its rule numbers (I1 to I17, R1 to R12) are used below as that design numbers them.

This note is a design log, not a published page. A **companion** is the persona that talks, remembers and acts, on every surface: the web app, a phone, the TV, chat and bots. A **bot** is one sensor and voice a companion can have; nothing here needs one. `SPEC/` is commons `spec/schemas/`, `HOME/` is the Home repository, `BH/` is commons `bot-host`, the bot-neutral sensor interface. Every number is a starting value and is unverified until its phase in section 8 measures it. In the source tables, "opened" means the page was read during this research (2026-12-24) and "unread" means it was not, so the claim rests on memory or a search snippet.

## 1. What the owner asked for, and what must change first

The companion should learn as a person in the house would, through whichever surface it speaks. Two examples set the bar:

- Lucia speaks Portuguese to the companion, so it learns that she speaks Portuguese.
- Oliver holds and moves a game controller for many minutes. The companion infers that he plays video games, glances at the screen to see what is on, looks the game up and remembers it.

Earlier examples: it sees a TV and learns the brand from the logo; it meets a girl, keeps her face and voice, and binds her name when it later hears it; it learns who is whose sister; it sees pajamas with a cartoon character and guesses a liking.

One line in the earlier design stands in the way. The people and sound sources design, section 5 (Memory), says "No inferred facts": a fact is attached only when a person says it. This note replaces that line with a narrower one: **an inferred fact is allowed, but it starts as a guess, is never said as a statement until promoted, and some kinds of fact are never inferred at all** (section 4). Everything else in that design stays: its gate decides which sounds and faces belong to a real person, and this note only consumes evidence that passed it.

## 2. How the brain does it, and what that changes here

Only findings that change the design are listed.

| Finding | What it changes in this design | Source |
|---|---|---|
| Two learning systems: the hippocampus stores single episodes fast, the cortex learns slowly, and replay interleaves new with old so new learning does not overwrite old | Two speeds. The fast system holds what it perceived and acts on it at once, as a person does. The slow system decides what becomes a durable belief, and replays old facts while idle. Nothing waits for the slow one | McClelland, McNaughton and O'Reilly 1995 ([McClelland 1995 on PubMed](https://pubmed.ncbi.nlm.nih.gov/7624455/), unread); [catastrophic interference, Wikipedia](https://en.wikipedia.org/wiki/Catastrophic_interference) (opened) |
| Learning is proportional to surprise: a cue that is already predicted adds almost nothing (Rescorla and Wagner 1972) | Evidence that a confirmed fact already predicts adds no weight. Evidence that contradicts a prediction gets attention first and feeds the curiosity queue | [Rescorla-Wagner model, Wikipedia](https://en.wikipedia.org/wiki/Rescorla%E2%80%93Wagner_model) (opened); Schultz, Dayan and Montague 1997 ([Schultz 1997 on PubMed](https://pubmed.ncbi.nlm.nih.gov/9054347/), unread) |
| Sleep replays the day in compressed form and scales synapses back, which keeps strong traces and frees capacity | Background consolidation while idle: replay, prune, decay. Forgetting is a designed step, not a failure. A person awake still understands and acts; sleep only tidies | [Sleep and memory, Wikipedia](https://en.wikipedia.org/wiki/Sleep_and_memory) (opened); Diekelmann and Born 2010 ([Diekelmann and Born 2010 on PubMed](https://pubmed.ncbi.nlm.nih.gov/20046194/), unread) |
| A new fact that fits an existing schema consolidates much faster | A fact that fits a confirmed frame needs less evidence: once "Oliver plays video games" is confirmed, "the game today is X" needs one clean reading | Tse et al. 2007 ([Tse 2007 on PubMed](https://pubmed.ncbi.nlm.nih.gov/17412951/), unread) |
| Memories carry no source label. People infer the source later and get it wrong: imagined things are remembered as seen | Every evidence item stores its source and modality at write time. An inference is stored as an inference forever, and the companion's own speech never counts as evidence | Johnson, Hashtroudi and Lindsay 1993, via [source-monitoring error, Wikipedia](https://en.wikipedia.org/wiki/Source-monitoring_error) (opened) |
| Illusory truth: repeating a statement raises belief in it, even for people who know better (Hasher 1977, Fazio 2015) | Repeats from one source count once. Confidence grows only with independent evidence groups (section 4) | [Illusory truth effect, Wikipedia](https://en.wikipedia.org/wiki/Illusory_truth_effect) (opened) |
| Confirmation bias: people look for support, and about half of a belief survives after its evidence is exposed as fake | Contrary evidence is handled in the turn it appears, and consolidation searches for more of it for each guess. A fact whose premise is withdrawn is recomputed, never left standing | [Confirmation bias, Wikipedia](https://en.wikipedia.org/wiki/Confirmation_bias) (opened in part); Nickerson 1998 (unread) |
| Spaced exposures beat massed ones (259 of 271 comparisons in Cepeda 2006). Learners also seem to hold one guess and verify it, not tally everything | Promotion counts distinct days, not events. The curiosity loop is "propose, then verify" | [Spacing effect](https://en.wikipedia.org/wiki/Spacing_effect) and [statistical learning](https://en.wikipedia.org/wiki/Statistical_learning_in_language_acquisition), Wikipedia (both opened) |
| A face becomes familiar through many varied views, and unfamiliar faces are often split into several people | Already in the people design (varied exemplars, merge rules). Here: evidence gathered under a weak identity match is weak evidence | Jenkins, White, Van Montfort and Burton 2011 ([Jenkins 2011 on PubMed](https://pubmed.ncbi.nlm.nih.gov/21696335/), unread) |

## 3. How others do it, and what we take

| System or theory | Mechanism | What we take, and what we leave | Source |
|---|---|---|---|
| Generative Agents | A text memory stream; retrieval adds recency (decay 0.995 per hour), importance (1 to 10) and relevance; a reflection runs when summed importance passes 150 | The reflection idea becomes background consolidation. We leave free-text reflections that become new memories with no evidence trail: that is how a system talks itself into things | [Park et al. 2023](https://arxiv.org/abs/2304.03442) (opened) |
| MemGPT, Letta | The model edits its own core memory by tool call | Left. A model that rewrites its beliefs in one call has no promotion gate | [Packer et al. 2023](https://arxiv.org/abs/2310.08560) (opened); Letta docs (unread) |
| Mem0 | Extract candidate facts, compare with the 10 nearest memories, choose add, update, delete or no-op | The compare step. Left: one model call decides truth | [Chhikara et al. 2025](https://arxiv.org/html/2504.19413) (opened) |
| Zep, Graphiti | Raw episodes kept; facts link back to them; each fact has valid and invalid times; a contradiction closes the old fact and deletes nothing | Taken whole: `valid_from`, `valid_to` and `superseded_by` are already in `SPEC/memory-record.schema.json` | [Rasmussen et al. 2025](https://arxiv.org/html/2501.13956) (opened) |
| Voyager | An automatic curriculum proposes the next thing to try; results are verified against the environment before a skill is kept | The curiosity loop: propose a check, verify against the world, store only what passed | [Wang et al. 2023](https://arxiv.org/abs/2305.16291) (abstract opened) |
| NELL | Read the web forever, keep confidence-weighted beliefs. Known failure: semantic drift, where one wrong belief breeds more (cookies became baked goods, then files) and people had to clean up | The central warning. An inferred fact may never serve as evidence for another fact until it is confirmed | [Never-Ending Language Learning, Wikipedia](https://en.wikipedia.org/wiki/Never-Ending_Language_Learning) (opened); primary paper unread |
| Home products | Google Nest asks "do you know this person?" per new face and offers merge, "not a person", forget and delete library. Apple Home has the user name recent visitors. Alexa Voice ID is a profile the user makes and deletes | The People page actions in section 4, including "not a person". Naming stays a human act. Alexa+ memory and Google Voice Match are unread | [Google Nest help](https://support.google.com/googlenest/answer/9268625), [Apple iPhone guide](https://support.apple.com/en-kz/guide/iphone/face-recognition-iph04af43727/16.0/ios), [Amazon help](https://digprjsurvey.amazon.com/csad/help/node/GVGTM57CWHHHFMY6) (all opened) |
| Truth maintenance | Each belief records its justifications; when one is withdrawn, dependents are re-derived | `derived_from` on every inferred fact, with recomputation on retraction | [Reason maintenance, Wikipedia](https://en.wikipedia.org/wiki/Reason_maintenance) (opened); Doyle 1979 and de Kleer 1986 unread |
| AGM belief revision | To accept something new that conflicts, first give up the least entrenched belief, changing as little as possible | The entrenchment order in section 4 | [Logic of belief revision, Stanford Encyclopedia](https://plato.stanford.edu/entries/logic-belief-revision/) (opened) |
| Record linkage (Fellegi and Sunter) | Agreement weights are summed as log-likelihoods; two thresholds leave a middle zone for a human | The confidence formula and the three zones: reject, ask, accept | [Record linkage, Wikipedia](https://en.wikipedia.org/wiki/Record_linkage) (opened) |
| Dempster-Shafer | Combines belief masses and keeps "unknown" explicit, but assumes independent evidence and gives absurd results under high conflict (Zadeh's example) | Left, see decision D2. We keep its good idea, an explicit unknown, as a status | [Dempster-Shafer theory, Wikipedia](https://en.wikipedia.org/wiki/Dempster%E2%80%93Shafer_theory) (opened) |
| A-MEM, ReMEmbR | Notes that link to and rewrite older notes; robot memory of what was seen, with time and place | Linking and time-and-place stamps, yes. Rewriting old evidence, no | [Xu et al. 2025](https://arxiv.org/abs/2502.12110), [Anwar et al. 2024](https://arxiv.org/abs/2409.13682) (abstracts opened) |
| iOS interruption levels | Passive, Active, Time Sensitive and Critical; Critical passes Focus and mute and needs Apple's approval | Mapped onto MaiPai's three levels (section 4). The reserved, short critical list | [Apple interruption level reference](https://developer.apple.com/documentation/usernotifications/unnotificationinterruptionlevel) and [Apple guidance on managing notifications](https://developer.apple.com/design/human-interface-guidelines/managing-notifications) (both unread: the pages returned no text) |
| Wireless Emergency Alerts | National, imminent threat, public safety and AMBER classes; national alerts cannot be turned off, most others can | Some kinds fixed on, the rest narrowable. Outside alerts are a later relay, not perception | [Wireless Emergency Alerts, Wikipedia](https://en.wikipedia.org/wiki/Wireless_Emergency_Alerts) (opened); [FCC guide](https://www.fcc.gov/consumers/guides/wireless-emergency-alerts-wea) (unread, refused) |
| Open-set recognition | A classifier needs a "none of the above" answer | Every recognizer here (language, activity, logo, title) returns unknown below its threshold | Scheirer et al. 2013 (unread) |
| Knowledge Vault | Fuses several extractors and a prior into one calibrated probability | Agreement of different extractors counts as independent; the same extractor twice does not | [Dong et al. 2014, abstract](https://research.google/pubs/knowledge-vault-a-web-scale-approach-to-probabilistic-knowledge-fusion/) (opened) |

No source was found for two claims this design relies on: that counting correlated evidence twice inflates belief, and that a wrong merge costs more than a wrong split. Both are stated here as our own reasoning.

## 4. The design

### Two loops

The owner's correction (2026-12-24) sets the shape: a person who sees a five year old holding a knife understands it and acts then, and does not save it for the night. So there are two loops, and only the fast one is ever on the path to an action.

```
fast loop, every perception and every turn (milliseconds to seconds)
  perceive -> check at the source -> update working memory -> salience gate -> act now
                                            |                                    |
                                            +--> write evidence to the fact -----+--> reply, glance, lookup, question, alert
slow loop, when idle and on triggers (minutes, spread over days)
  look for the opposite -> replay old facts -> decay, prune, expire -> queue "still true?" checks
```

1. **Perceive.** The gate in the people design labels each stretch: live person, remote person, playback, self, unattributed.
2. **Check at the source.** Before anything is believed, four checks run on the observation itself: identity level, live or playback, sincerity (for speech), and plausibility against the scene. A failed check stops the observation there (section 5).
3. **Update working memory.** The scene model gains or changes a working belief, with a confidence.
4. **Salience gate.** Decides what needs attention now.
5. **Act now.** The next reply, glance, lookup or question uses the working belief at once.
6. **Write evidence.** In the same step the evidence is added to the durable fact record and its confidence is recomputed. This is arithmetic, not a batch job.
7. **Consolidate in the background.** Maintenance only. No reply, alert or promotion waits for it.

### Working memory and working beliefs

Working memory is the scene model of the people design, extended: who is here, what each person is doing, what is playing, what just changed, and what the companion expects next. It lives in RAM on the hub and is rebuilt from sensors.

A **working belief** is a claim in working memory: "Lucia is speaking Portuguese", "this person said her name is Marlow", "Oliver is holding a game controller". It has a confidence and a scope of one encounter. It has working effect at once:

| Just perceived | Usable | Limit |
|---|---|---|
| A name the bound speaker gave | In the next sentence | Told by the person, so the durable fact is also `confirmed` at once |
| A language, from one utterance of 2 s or more at 0.8 | The next reply switches | Scoped to this encounter until the durable rule is met |
| An activity, from a few seconds of frames (I14) | The next glance or question may follow it | Says nothing about habit |
| A screen title read at 0.8 | Answers "what am I watching?" at once, worded as a reading: "It looks like Star Harbor" | A lookup may correct it |
| A guess from an inference | Aims a glance or a question only | Never stated |

The rule for acting on a working belief is **reversibility**. A cheap, reversible act (switch language, look, ask) needs 0.5. A statement of fact to the person needs 0.8, or the durable fact at `confirmed`. Telling a third person needs `confirmed`. A working belief ends with the encounter. What outlives it is the evidence already written to the fact record.

### The salience gate

Every change in working memory is ranked, first match wins:

| Rank | Class | Test | Budget from cue to first action |
|---|---|---|---|
| 1 | Urgent | An event in the urgent table below | Attend within 1 s, speak within 3 s, notify within 5 s |
| 2 | Addressed | A person is talking to the companion | The normal turn budget; what was learned this turn is used in the reply |
| 3 | Surprise | The observation contradicts a working belief or a confirmed fact (a prediction error) | A look within 2 s when free; the conflict is handled this turn, not later |
| 4 | Novelty | Something new that no belief predicted and curiosity can check | A glance when the curiosity score allows |
| 5 | Routine | Already predicted | Evidence is counted inside its group cap; nothing else happens |

An urgent event interrupts the companion's own speech and any curiosity check. Rank 3 is where surprise gating from section 2 lives: predicted input costs almost nothing, and the unexpected gets the attention.

### Urgent events

Detection has two steps so that the fast step can be cheap and the acting step can be sure. A **cue** is a cheap detector firing, on a bot or on the hub. A **confirming look** is up to 2 s of frames (I14) or a second modality. An alarm sound needs no look.

| Event | Cue | Confirmed by | At once | Then |
|---|---|---|---|---|
| A child handling something dangerous (a knife, scissors, a lighter, medicine) | Object detector: a listed object in the hands of a child-size person. Unsure age counts as a child | 2 s of frames show it held, not on a table or a screen; no adult is facing the child | Turn toward the child. Say one calm line: "Sprout, please put that down and get a grown-up." | Notify the named adults. Keep watching. Repeat once after 20 s; notify again at 60 s if no adult has come |
| A fall | A posture change to lying, fast, from the action frames | The person stays down for 5 s | Turn toward. Ask "Are you okay?" | An answer of yes ends it. No answer in 15 s, or a no: notify (I15) |
| Smoke, or a smoke or carbon monoxide alarm | The sound-event tagger; a sensor Home Assistant reports | Two windows of the sound, or the sensor | Say "The smoke alarm is sounding. Get out and call for help." | Notify every adult. Repeat while it sounds |
| A crying baby or child | The sound-event tagger, live source | 10 s of crying, not playback | Turn toward. To a child who can talk: "I'm here. I'm getting a grown-up." | Notify if no adult is in the room after 30 s (I15) |
| A stranger at the door, or a person while the home is meant to be empty | An unknown face on a door camera an admin added, or any person when presence says empty | A second look 2 s later; not a `still` face | Nothing is said to the person | Notify (I15). Never names or looks up the stranger (I4) |
| Self-harm words | The existing crisis handling | Unchanged | Unchanged: `docs/SAFETY.md` fixes it for everyone | Unchanged |

Turning, glancing and looking need a sensor that can aim. Where there is none, that step is skipped and the spoken line and the notices go out unchanged.

**What it never does.** It does not touch, block or restrain. It does not lock, unlock or switch anything. It does not call emergency services by itself. It never says a person is safe or hurt for certain: a notice says what was noticed (I15). It is not presented as a safety or medical device (the shared limit on I9 to I17). For a safety emergency the spoken line always includes getting an adult or calling for help, as `docs/SAFETY.md` requires at every level.

**Acting or staying quiet.** A missed knife costs far more than a needless "please put that down", so the thresholds are uneven, and cheaper acts fire earlier:

| Act | Confidence needed | Cost if wrong |
|---|---|---|
| Turn and look | 0.3 | None. A look is also the confirming step |
| Speak the calm line | 0.5 after the look | A startled or annoyed person |
| Notify an adult | 0.6, or 0.5 with nobody else in the room | Alert fatigue, which is the real risk |

Alert fatigue is held down four ways. A notice for the same event repeats at most once per 10 minutes. An adult in the room and facing the child drops the response to a look. Each notice has a "false alarm" action, and three of those for one event kind in one context (a teen cooking at the counter at dinner time) raise that context's threshold by 0.1, to a ceiling of 0.8. And a scene on a screen in playback produces no cue at all.

**What is learned from it.** Nothing about the person. An urgent event writes no fact, guess or routine. "Sprout plays with knives" is never written.

### Notification levels

The owner's direction (2026-12-24) is to follow the iOS model: ordinary alerts honor Do Not Disturb, and a short reserved class passes it. The org standard `docs/NOTIFICATIONS.md` already has that shape in three levels, so this design adds no level and declares its events in the same catalog.

| iOS level | What iOS does | MaiPai level | What MaiPai does |
|---|---|---|---|
| Passive | Silent, no wake | `passive` | Batched into a digest, up to three times a day |
| Active, Time Sensitive | Shown now; Active honors Focus, Time Sensitive may pass Focus and still obeys the ringer | `time_sensitive` | Delivered now, held during quiet hours |
| Critical | Passes Focus and the mute switch; needs an entitlement Apple grants for health and safety | `immediate` | Delivered now, everywhere, through quiet hours; on a bot it interrupts |
| Government emergency alerts (AMBER, severe weather, national) | A separate system; most classes can be turned off, national alerts cannot | none | Not perception. See "Outside alerts" below |

MaiPai has no level between Active and Time Sensitive, and this design does not need one.

**Every learning output, by level.** Ordinary learning is quiet by default. It never passes quiet hours, quiet mode, a call, or a person's own Do Not Disturb.

| Output | Level | How it reaches a person |
|---|---|---|
| Evidence written, a belief changed, a fact promoted or expired | No notification | The People page shows it. The companion never announces it |
| A guess (`seen_once`, `candidate`) | No notification | Listed apart on the People page |
| A glance or a lookup | No notification | The lookup appears on the privacy page's log; a glance is not made in quiet hours or quiet mode |
| A confirming question ("Were you playing Star Harbor?") | Spoken offer, treated as `passive` | Once, at a natural moment in a conversation the person started; dropped, not queued, in quiet hours |
| A "still true?" check | `passive` | A People page item; asked aloud only inside a conversation on that topic |
| Something for an admin to settle: an unresolved conflict, a frozen identity, a threshold raised by false alarms | `passive`, audience admins | The digest |
| A fall answered with "I'm fine", a look that found nothing | No notification | The admin log |
| An urgent event from the fixed list | `immediate` | The spoken line now, and a notice to the named adults on every device, through quiet hours |

**The critical list is short and fixed.** iOS reserves Critical for apps Apple approves. Here the list in code plays that part: only these kinds may be `immediate`, a model can never raise an event to it, and adding a kind is a `RULES.md` change by the owner.

| Kind | An adult may | An adult may not |
|---|---|---|
| Smoke or carbon monoxide alarm heard | Choose who is told beyond the adults | Turn it off |
| A child handling something dangerous | Raise the threshold by up to 0.1, mark false alarms, turn off the spoken line when an adult is in the room | Turn it off, or remove every recipient |
| A fall with no answer | Choose recipients (I16 carers included) | Turn it off for a child or for a person an admin marked for care |
| A crying baby or child with no adult near | Turn it off, set hours | none |
| A stranger at the door, a person while the home is meant to be empty | Turn it off, set hours, drop it to `time_sensitive` | none |
| Self-harm words | Nothing: `docs/SAFETY.md` fixes crisis handling for everyone | Change it |

The first three follow the rule in `docs/SAFETY.md` that a safety emergency is always answered. At least one adult always stays a recipient. The last two before crisis handling are the "most classes can be turned off" part of the iOS model.

**A child's companion.** The same levels answer it. On a companion assigned to a minor or a guest, ordinary speaking first stays off, as I17 and D1 say, so that companion asks no confirming questions and makes no remarks. The `immediate` kinds still run there: the calm line is spoken to the child in the fixed wording, and the notice goes to the child's parents, which is the routing `docs/NOTIFICATIONS.md` gives a child's events. A child cannot silence, narrow or see the settings for them.

**The record.** Every `immediate` event writes one line to the admin log that `docs/NOTIFICATIONS.md` already requires, with its evidence as words and numbers: the kind, the cue and its score, what the confirming look found, the threshold in force, who was present by role, what the companion did and when, who was told, and any "false alarm" mark. No frame, audio or transcript is kept. I15 stores the notice text alone today, so this record is a rule change (section 9).

**Outside alerts.** A flood watch or an AMBER alert is not something the companion perceives, so it is outside this design. A later item for the notification system: Home could relay a public weather or civil alert feed the household picks, such as the free National Weather Service feed for its area, as declared events, with severe warnings at `immediate` and watches at `time_sensitive`. No keyed or paid service, and a row on the privacy page.

### The fact record

A fact is the existing `MemoryRecord`. It already has `fact_confidence`, `confidence_evidence`, `conflicts_with`, `valid_from`, `valid_to` and `superseded_by`. No second fact shape is added. The additions are all optional fields, so the change is additive.

| Field | Values | Meaning |
|---|---|---|
| `text`, `person`, `subject_id`, `category` | existing | The claim, whose record it is, the entity it is about |
| `fact_type` (new) | `name`, `language`, `relationship`, `residency`, `device_brand`, `activity_event`, `hobby`, `taste`, `routine` | Picks the promotion rule |
| `belief_status` (new) | `seen_once`, `candidate`, `confirmed`, `contradicted`, `expired` | The belief's standing. The existing `status` (`active`, `superseded`, `archived`) keeps its meaning |
| `origin` (new) | `told_self`, `told_adult`, `observed`, `inferred`, `looked_up` | The strongest kind of evidence the fact has had. Never upgraded by repetition |
| `cardinality` (new) | `one`, `many` | A name is `one`. Languages and hobbies are `many`, so a second language is not a contradiction |
| `derived_from` (new) | list of record ids | The facts an inference rests on |
| `blocked_until` (new) | time or null | Set when a person says the fact is wrong; it is not relearned from observation before then |
| `fact_confidence` | 0 to 1, existing | Computed from the evidence below, never incremented |

Each entry in `confidence_evidence` gains optional fields:

| Field | Values | Meaning |
|---|---|---|
| `kind` | existing kinds plus `observation`, `inference`, `lookup`, `prediction_passed`, `prediction_failed` | What happened |
| `modality` | `speech_words`, `speech_language`, `vision_object`, `vision_activity`, `vision_text`, `sound_event`, `web_text`, `dashboard` | The sense or channel |
| `encounter_id`, `device_id` | ids | Which sighting, which sensor or bot. Makes rollback possible |
| `identity_level` | `two_signal`, `single`, `tentative` | How sure the system was of the person at that moment |
| `weight` | number | Log-odds points from the table below |
| `source_ref` | text | For a lookup: the page address. For speech: the turn id |

### Confidence

Confidence is a sum of log-odds points passed through the logistic function, the Fellegi-Sunter shape:

`L = prior(fact_type) + sum over evidence groups of min(cap, sum of weights in the group x decay)` and `fact_confidence = 1 / (1 + e^-L)`.

An **evidence group** is one (calendar day, encounter, modality family) triple. Ten Portuguese sentences in one evening are one group. This is the defense against illusory truth: repetition inside a group cannot push past the cap.

| Evidence | Weight |
|---|---|
| The person says it about themself, sincerely, as the bound speaker | +4.0 |
| A confirmed household adult says it about someone | +3.5 |
| A direct observation at `two_signal` identity with recognizer score 0.8 or more | +1.5 |
| A direct observation at `single` identity, or score 0.6 to 0.8 | +0.7 |
| A direct observation at `tentative` identity | +0.3 |
| A prediction the fact made came true | +1.5 |
| A text lookup agrees (things only, never people) | +2.0 |
| An inference from confirmed facts | +0.5, and at most +1.0 in total |
| A prediction failed, or a contrary observation | -1.5 |
| The person denies it | Sets `contradicted`, no arithmetic |
| Cap per group | 2.0 for observations; told evidence is not capped |

### Promotion rules by fact type

These rules govern the durable fact, not the working belief, which acts at once inside its encounter. They are evaluated the moment evidence arrives: when Lucia speaks Portuguese on a second day, the fact is confirmed then, not at night. They take days only because they ask for separate days, which is the spacing finding of section 2.

`seen_once` means one group. `candidate` needs two groups, or one group plus a passed prediction, and confidence of 0.5 or more. `confirmed` needs confidence of 0.9 or more, the type's own rule, and no unresolved contrary evidence. A statement by the person or a confirmed adult confirms at once, except where the table says otherwise.

| Fact type | Prior | Rule for `confirmed` without being told | Half-life of evidence | Never |
|---|---|---|---|---|
| `name` | none | Told only. Never read from a shirt, a screen or a guess | none | Inferred |
| `language` (speaks X) | -2.0 | 2 distinct days, each with 20 s or more of the person's own live speech in X | 180 days | From a voice on a screen in playback |
| `language` (prefers X with the companion) | -3.0 | The person chose X after the companion spoke another language, on 3 distinct days | 90 days | From one visit |
| `relationship` | -3.0 | Told only for kin terms ("my sister"). "Often here together" may be noted as a `routine`, never as kinship | 2 years | From looks, age or closeness |
| `residency` (lives here) | -3.0 | Stays `candidate` from observation (seen on 10 of 30 days, in 3 parts of the day). Only an adult confirms | 60 days | Grants access |
| `device_brand` | -1.5 | The logo or boot screen read on 2 separate looks at 0.8 or more, or 1 look plus a lookup that fits the model text | 1 year | From a logo shown inside a program or an ad |
| `activity_event` (did X at time T) | +0.5 (a witnessed event); -1.0 for a detail read off a screen | One clean observation of 10 minutes or more at `two_signal` or enrolled identity. A detail such as a title needs two modalities. Episodic tier | 30 days, then archived | From playback |
| `hobby` (does X regularly) | -2.5 | 3 sessions of 10 minutes or more on 3 distinct days within 30 days | 90 days | From one long session |
| `taste` (likes X) | -3.0 | Chosen or used on 3 occasions spread over 14 days or more, or told on 2 distinct days, or told once and seen once | 120 days | From clothing or a gift alone; that stays `seen_once` and can only prompt a question |
| `routine` | -2.5 | The same pattern on 5 of 14 days | 30 days | Said aloud to anyone else |

**Never inferred, for anyone:** health, mood as a trait, religion, politics, sexuality, ethnicity, money, pregnancy, and an exact age. These are stored only when the person says them, and then as `sensitive`. This is the replacement for "no inferred facts".

**Schema fast path.** When a confirmed fact predicts a new one, the new one needs one group. With "Oliver plays video games" confirmed, a single clean reading of a new title confirms "Oliver played that title today".

### Decay, forgetting and contradiction

- **Decay.** Each group's contribution halves every half-life. A confirmed fact that falls under 0.7 returns to `candidate` and joins the curiosity queue as "still true?". Under 0.3 it becomes `expired`, gets a `valid_to` and is said only in the past tense. Use by itself never refreshes a fact; only new evidence does.
- **Seen-once expiry.** A `seen_once` fact with no second group is deleted after 30 days. A `candidate` with no new group is deleted after 90.
- **Contradiction, `one` cardinality.** Handled in the turn it appears (salience rank 3). Both records get `conflicts_with` and neither is said aloud. Resolution by entrenchment, strongest first: told by self, told by adult, looked up, observed, inferred. Inside a tier, the newer evidence wins if its confidence is higher by 0.2. Otherwise the companion asks (below). The loser gets `superseded_by` and `valid_to`; nothing is deleted except on request.
- **Contradiction, `many` cardinality.** A new value is a new fact. Only an explicit denial contradicts.
- **Retraction.** When a fact is contradicted, expired or forgotten, every fact listing it in `derived_from` is recomputed without it at once.
- **"That is wrong."** The fact becomes `contradicted` and `blocked_until` is set 180 days ahead. Observation cannot relearn it sooner; only the person saying the opposite can.

### Background consolidation

What a person's brain does while resting, and nothing more. It runs after an encounter ends, after 5 minutes with nobody addressing the companion, on triggers (a contradiction, "that is wrong", a merge or a split of identities, a retraction), and at least once a day. It is interruptible: any rank 1 or 2 event stops it. Each run gets at most 5 minutes of model time.

1. **Look for the opposite.** For each `candidate`, search the person's facts and this encounter's evidence for contrary signs. A candidate that was never exposed to a possible contradiction is flagged, and the online rule will not confirm it.
2. **Replay.** Re-score 20 older confirmed facts, oldest check first, so drift is caught.
3. **Decay, expire, prune.** Apply half-lives; demote, expire and delete as above.
4. **Fit to schemas.** Link new facts to the confirmed facts that predict them.
5. **Queue.** Write "still true?" and other open questions for the curiosity loop.

A model may propose claims and links here. It never sets a status; the rules in code do.

**What is kept between the loops.** There is no separate buffer of raw notes waiting for a batch. An observation that passed its checks becomes one evidence entry on a fact record straight away, as words and numbers: "vision_activity, holding a game controller, 20:02 to 20:16, score 0.86, encounter E". Frames, audio and transcripts are dropped as rule I2 says. Writing an observed `seen_once` fact to disk needs a rule change (section 9). Until then such a fact stays in RAM until told evidence or a second group arrives, and a restart loses it.

### The curiosity loop

Each open question gets a score: `gain x feasibility - intrusion`. Gain is how far the answer would move a fact toward a threshold (0 to 1). Feasibility is whether a cheap check exists now (0 to 1). Intrusion is 0 when idle, 0.3 when people are talking, 1.0 when the companion is addressed, in quiet mode, on a call, or held. A check runs at 0.3 or more. Budgets: 3 glances per activity session, one per 5 minutes; 6 lookups per day; 1 spoken question per person per day.

| Check | When | Limit |
|---|---|---|
| Glance | Now, while the thing is happening: a known screen or object could settle it and a sensor that can aim may move (scan rules, I9) | Hold 1.5 s. What is understood from any screen is kept only as a labeled gist, and whether it is ever mentioned is decided by the [discretion design](discretion-2026-12-24.md). A private screen (mail, messages, documents, accounts, adult content) gets no second glance and no lookup |
| Local knowledge | Always first | The hub's own model answers with a confidence; under 0.7 counts as unknown |
| Text lookup | In the same minute, when local knowledge is unknown, the subject is a thing or a published work, and the household's search is on | Words only, through the household's own search. The query never contains a person, a name, speech, or text from a private screen (I5). No face, logo crop or audio leaves the home. Never for a question raised by a child's activity |
| Ask | The fact is a `candidate`, the person is present and bound, nobody else is, and the topic is at hand | Once per fact. Never for sensitive kinds |
| Wait | Everything else | The question stays open until it expires with its fact |

### Ask, stay silent, say aloud

| Status | Kept | Used silently | Said aloud |
|---|---|---|---|
| `seen_once` | Yes, 30 days | Only through its working belief, inside the encounter that produced it | Never as a fact |
| `candidate` | Yes | For reversible acts: the opening language, where to look, what to ask | Only as a question to the person it is about, alone: "Were you playing Star Harbor earlier?" |
| `confirmed` | Yes | Yes: reply language, context for answers | To the person. To others only for non-sensitive facts about a household member, by the existing "using what it knows" rule in the people design |
| `contradicted` | Yes, as a block | To avoid relearning | Never |
| `expired` | Yes | No | Past tense only, when asked |

The companion never announces that it learned something ("I noticed you speak Portuguese"). A person does not, and the fact shows in behavior and on the People page.

### See, correct, delete

- **"What do you know about me?"** covers ordinary facts only; anything the discretion design marks is never read aloud and is in the person's signed-in log. It follows the people design's rule for who may hear facts. Each fact is read with its source: "You told me", "I have seen it three times", "I looked it up". Guesses are offered apart: "I also have two guesses. Want to hear them?"
- **"That is wrong"** and **"forget that"** contradict or delete one fact. **"Forget me"** deletes the person's facts, evidence and working beliefs with the identity.
- **The People page in Home** lists each fact with status, evidence count, first and last date, and source. Actions: Right (adds adult confirmation), Wrong, Forget, Not this person (moves the fact's encounters to another identity), Not a person.
- Each person sees their own facts and guesses, signed in, and nobody else's: not an admin and not a parent, who see a count and can delete ([discretion design](discretion-2026-12-24.md), decision D12). What may be said aloud is decided by that design's gate.

## 5. False positives, one mechanism each

The defenses run at the moment of perceiving, in step 2 of the fast loop, because a working belief acts within seconds. The slow loop repeats them as a second line.

| Failure | Mechanism |
|---|---|
| Two people merged into one | Every evidence entry carries `encounter_id`. A split moves each encounter's evidence with its identity, and both people's facts are recomputed. Facts learned under `tentative` identity carry +0.3 and cannot confirm anything alone |
| One person split in two | On merge, evidence lists are unioned by group, so the same evening is not counted twice. Conflicting `one` facts go to `conflicts_with`, not to a silent winner |
| A TV or phone voice taken for a person | Only stretches the gate judged live (or a declared call) produce observations about a person. Playback produces a source event. Evidence from a call is `tentative` |
| A photo or poster taken for a face | `still` and playback `on_screen` faces produce nothing. "Not a person" on the People page deletes the identity and blocks that print |
| A visitor taken for a resident | `residency` is its own fact and observation cannot confirm it. A guest's facts expire with the guest's aging table |
| A one-off promoted to a preference | Distinct-day rules. An event is stored as an event; `hobby` and `taste` are separate facts with their own counts |
| A stale fact | Half-life decay, demotion to `candidate`, a "still true?" check, then `expired` and the past tense |
| A joke or sarcasm ("I love broccoli") | The memory judge rates sincerity from the words, laughter in the sound events, and conflict with confirmed facts. A doubtful statement enters at +1.0, not +4.0, and a told `taste` needs a second day or matching behavior |
| The companion convincing itself | Its own speech and its own recalls are never evidence. An inference is capped at +1.0 and cannot support another fact until confirmed. Repeats inside a group are capped. Consolidation looks for the opposite |
| A wrong working belief acted on at once | Only reversible acts run under 0.8, and the next observation corrects them: a reply in the wrong language switches back on the next utterance. Plausibility against the scene runs first: a "knife" in a room where a cooking show is playing is checked against the screen box |
| A false urgent alert | The confirming look, the uneven thresholds, the adult-present rule, the 10 minute repeat limit and the "false alarm" feedback in section 4 |
| A model's wrong reading (wrong language, wrong title) | Open-set thresholds: under 0.6 nothing is noted. A lookup that does not fit lowers the reading. Two different recognizers agreeing count as two modalities; one recognizer twice does not |
| A lookup returns the wrong thing | Two results must agree on kind and title. The stored thing keeps its `source_ref` and date so a person can see why |
| Children | A minor's inferred facts are readable by that minor only and are never said to anyone else. No lookup is triggered by a minor's activity. Existing age protections on prints and disclosure apply. A visiting child gets told facts only |
| Overheard private matters | Facts are extracted only from speech addressed to the companion or to the room in its presence by the bound speaker about themself; third-party talk about an absent person creates nothing. The never-inferred list applies |

## 6. The two examples, worked

Each table shows the fast loop first and the durable fact in its own column.

### Lucia speaks Portuguese

Lucia is a familiar, named person. Durable fact: "Lucia speaks Portuguese", type `language`, prior -2.0.

| When | In the moment (fast loop) | Durable fact |
|---|---|---|
| Day 1, 19:10:05 | Her first sentence, 4 s, bound by face and voice, language score 0.93. Checks pass: live, `two_signal`, not playback. Working belief "Lucia is speaking Portuguese", 0.93 | Created at once: -2.0 + 1.5 = -0.5, confidence 0.38, `seen_once` |
| 19:10:07 | The reply is in Portuguese (reversible, needs 0.5). This is also the prediction: she will follow it | none |
| 19:10 to 19:12 | Five more sentences, 41 s in all. She keeps to Portuguese for two turns | The group reaches its cap: L = 0.0, 0.50. `prediction_passed` +1.5: L = 1.5, 0.82. `candidate` at 19:12 |
| After she leaves | Consolidation looks for the opposite and finds none | Unchanged |
| Day 3, 08:30:02 | She says good morning in Portuguese. The `candidate` fact already allowed a Portuguese greeting, and the working belief agrees | New group, +1.5 so far |
| Day 3, 08:31 | 22 s of her speech reached | Group capped +2.0: L = 3.5, 0.97. Two days of 20 s each: `confirmed` at that moment |

She also speaks English to others. `language` is `many`, so "speaks English" is a second fact and nothing conflicts. "Prefers Portuguese with the companion" is a different claim and is still `seen_once`. The companion never announces what it learned. Her page shows "Speaks Portuguese. Heard on 2 days."

Counter-cases. A Portuguese soap opera plays while Lucia sits silent: the gate judges playback at the source, no working belief names her, and the reply language does not change. Lucia says one Portuguese word as a joke in an English sentence: under 2 s, so nothing switches.

### Oliver and the controller

Oliver is an enrolled household member. The game name is invented.

| When | In the moment (fast loop) | Durable facts |
|---|---|---|
| Dec 24, 20:02:10 | A few seconds of frames (I14) show a controller in his hands with hand motion, score 0.86. Working belief "Oliver is using a game controller". Rank 4, novelty | Evidence starts on `activity_event` |
| 20:03 | The belief has held for 60 s. Open question "what is on the screen?": gain 0.6, feasibility 0.9 (a screen source is stored 40 degrees left), intrusion 0.1, score 0.44. Glance 1: the frame is classified "game, not private", read and dropped. No title | none |
| 20:08 | Glance 2, five minutes later. A pause menu reads "Star Harbor", 0.88. Working belief "the game is Star Harbor" | Detail: -1.0 + 1.5 = 0.5, 0.62, `seen_once` |
| 20:08:10 | Local model: unknown (0.3). Lookup through the household's search, the words "Star Harbor video game" and nothing else. Two results agree within 20 s: a space trading game | `lookup` +2.0: L = 2.5, 0.92, two modalities: title `confirmed`. A thing record is stored: kind game, title, genre, two page addresses, the date |
| 20:12 | Ten minutes of the activity reached | Event "played Star Harbor": 0.5 + 2.0 = 2.5, 0.92, `confirmed`. Hobby "plays video games": -2.5 + 2.0 = -0.5, 0.38, `seen_once` |
| 20:20 | Oliver asks, "Do you know what I'm playing?" The companion answers at once: "Star Harbor. I looked it up, it's a space trading game." | none |
| Dec 27 | 25 minutes, same title on one glance | Hobby at the 10 minute mark: L = 1.5, 0.82, two groups, `candidate` |
| Dec 28 | Oliver talks to the companion alone about his evening. It asks once: "Were you playing Star Harbor yesterday?" He says yes | `told_self` +4.0: L = 5.5, 0.99, hobby `confirmed` |
| If not asked: Jan 2 | 12 minutes | 3.5 less about 0.2 of decay, 0.96; 3 sessions on 3 days in 30: `confirmed` at the 10 minute mark |

Everything a person in the room would have done happened on Dec 24 inside six minutes: noticing, looking, looking it up, being able to talk about it. Only "this is a habit" took days, as it would for a person.

"Oliver likes Star Harbor" is a `taste`. Three sessions span 9 days, under the 14 it needs, so it stays `candidate` until a later session or his own word. If Oliver answers "no, that was my nephew's game", the events are `contradicted`, the hobby loses those groups and is recomputed at once, and the thing record stays, since the game still exists.

Counter-case: Oliver picks up a controller to move it off the couch. The working belief lasts 40 s, under the 60 s that earns a glance and the 10 minutes that earns an event, so nothing is noted.

## 7. Where each piece lives

| Layer | Owns | Notes |
|---|---|---|
| commons `spec` | The optional `MemoryRecord` fields and evidence fields in section 4; new `SceneObservation` kinds `activity`, `screen_text`, `speech_language`, `object_brand`. `SPEC/open-question.schema.json` exists and may fit the curiosity queue; unread, so phase 1 checks | First, and additive |
| Home | Person records, facts, working memory, the salience gate, the promotion rules, consolidation, the curiosity planner, lookups, notices, the People page, every spoken line | The only place that stores or decides. Works the same for any sense: a bot, an admin-added camera (I7), chat |
| commons `bot-host` | Bot-neutral code behind capabilities: forwarding structured observations, and a look request (bearing, purpose, hold time) the hub may send. Two new optional sensor capabilities, working names `curiosity_look` and `urgent_cues`, added to the registry in commons first; `camera` and `motion` already exist. Any sensor that can aim or capture may declare them, a bot or an admin-added camera. With `urgent_cues` the sensor runs the cheap cue detectors itself and turns toward a cue without waiting for the hub | A bot without `motion` still learns from what passes in front of it. The turn is local so the 1 s budget survives a slow link; words and notices still come from Home |
| A bot's own repository | Only its body half: turn to a bearing, capture frames when bot-host asks, and run the cue detectors on its own camera and microphones | No fact, rule or belief there |

A bot stores nothing and decides nothing. A bot with no Home learns nothing this way, which matches decision R12 in the people design. The web app, phone and TV need no bot: typed and spoken chat gives the same learning from told facts and speech.

Outside connections: lookups use the hub's local model first, then the household's own search (SearXNG, or the other sources `docs/PRIVACY.md` already allows), as text. No keyed or paid service is added. `docs/THIRD-PARTY-SERVICES.md` applies: a person's pace (hence 6 a day), cached results, back off on the first refusal. Its line "only what the user asked for, or would see next" was written for foreground requests, and a curiosity lookup is neither, so section 9 lists the clarification.

### Decisions this note proposes

Each becomes a numbered decision record when accepted. Status of all: proposed.

| # | Decision | Main reason | Turned down |
|---|---|---|---|
| D1 | Reuse `MemoryRecord` with optional fields; no new fact record | One definition (platform principle 4); CRED-01 already computes confidence from evidence | A separate `Belief` record |
| D2 | Summed log-odds with group caps, plus statuses | Simple to test and explain; caps handle correlated evidence; a status carries "unknown" | Dempster-Shafer (independence assumption, conflict behavior); a model-assigned confidence |
| D3 | Rules in code set every status; the model only proposes | A model that grades its own guesses is the NELL failure | Model-edited memory (MemGPT style) |
| D4 | Inferred facts allowed, with a never-inferred list | The owner's examples require inference; the list keeps the harm small | Keeping "no inferred facts" |
| D5 | Learning is online. Working beliefs act at once inside an encounter by the reversibility rule; durable rules are evaluated when evidence arrives; consolidation only maintains | Owner correction, 2026-12-24: people do not wait for the night. Spacing is kept by the day counts in the rules, not by a batch | Promotion only in an offline pass (this note's first draft); a held buffer of raw notes |
| D6 | An urgent tier with a cue, a confirming look and uneven thresholds, inside I14, I15, I17 and `docs/SAFETY.md` | A missed danger costs more than a needless calm sentence; fatigue is bounded by feedback | Treating a danger as one more observation; calling emergency services unasked |
| D7 | Reuse the three levels of `docs/NOTIFICATIONS.md`: ordinary learning is silent or `passive`, and only a fixed list of urgent kinds is `immediate`, with three kinds an adult cannot turn off | Owner direction, 2026-12-24, to follow the iOS model; MaiPai already has the matching levels | A new critical level; letting a model choose the level; every urgent kind switchable off |

## 8. Test plan and build order

Done means a test drives the real path: a recorded sensor fixture enters through a sensor interface's event feed (or the chat route for typed and spoken input), reaches a Home test hub, and the assertion reads the stored record, the spoken reply, the aim command or the notice, with its time. Each test below is written to fail first.

| # | Scenario | Passes when |
|---|---|---|
| T1 | Lucia's first Portuguese sentence | The next reply is in Portuguese; the fact is `seen_once` on the hub before that reply ends |
| T2 | Lucia, rest of day 1 | `candidate` at 0.82 by the end of the encounter, with consolidation switched off |
| T3 | Lucia, day 3 | `confirmed` within 1 s of the 20th second of speech, with consolidation switched off |
| T4 | Portuguese TV audio while Lucia is silent | No working belief about her, no evidence, the reply language is unchanged |
| T5 | 40 Portuguese utterances in one evening | Confidence equals T2's; the cap held |
| T6 | "My name is Marlow" from a bound stranger | The next sentence uses the name |
| T7 | Oliver, Dec 24 fixture | First glance within 90 s of the controller appearing; lookup sent within 10 s of the title read; the query equals the title text and contains no name; a question at 20:20 is answered with the title |
| T8 | Controller held for 40 s | No glance, no evidence |
| T9 | The screen shows a mail client during the glance | No text kept, no lookup, at most a labeled gist; nothing about it is ever volunteered |
| T10 | "I love broccoli" said with laughter, once | `taste` is `seen_once`, never spoken |
| T11 | A poster face in view for a week | No identity, no facts |
| T12 | A guest seen on 4 days | No `residency` above `candidate`; facts expire with the guest |
| T13 | Two identities are split after facts were learned | Each fact follows its encounters; confidences are recomputed at once |
| T14 | "That is wrong" on a confirmed hobby, then 3 more sessions | Still `contradicted` inside 180 days |
| T15 | A premise is contradicted mid-turn | Every fact with it in `derived_from` is recomputed before the reply |
| T16 | No evidence for 2 half-lives | Consolidation demotes to `candidate` and queues "still true?" |
| T17 | A child plays a game | No lookup leaves the hub; a parent or admin opening the child's page sees a count only |
| T18 | "What do you know about me?" with another person present | A count and an offer only |
| T19 | "Forget me" | Facts, evidence and working beliefs for the identity are gone; a restore does not bring them back |
| T20 | The companion says a fact aloud 5 times | The evidence list is unchanged |
| T21 | 7 lookups wanted in a day | The seventh waits |
| T22 | A child-size person picks up a knife, no adult in view | A sensor that can aim turns within 1 s, the calm line within 3 s, a notice within 5 s; no fact is stored |
| T23 | The same with an adult facing the child | A look only |
| T24 | A knife scene in a film on a screen in playback | No cue, no look, no notice |
| T25 | A teen cooks with a knife; three "false alarm" taps | The fourth evening produces no notice at the same confidence |
| T26 | A fall, then "I'm fine" | The question is asked; no notice |
| T27 | A fall, then silence | A notice at 15 s that says what was noticed and claims nothing |
| T28 | A smoke alarm sound during consolidation and during the companion's own speech | Both are interrupted; the line and the notice go out |
| T30 | A child with a knife during quiet hours | The line is spoken and the notice delivered; a confirming question queued in the same hour is dropped |
| T31 | An admin tries to turn off the smoke alarm kind, or remove its last recipient | Refused, with a message that says why and what can be changed |
| T32 | A knife event on a companion assigned to a child | The fixed line is spoken to the child and the parents get the notice; no confirming question is ever asked on that companion |
| T33 | A model output labels an ordinary event `immediate` | The catalog refuses it; delivery is `passive` |
| T34 | Any `immediate` event | The admin log line holds kind, cue score, look result, threshold, action times and recipients, and no frame or audio |
| T35 | Stranger-at-door turned off by an admin | No notice; the smoke kind still fires |
| T29 | A wrong-language reply (one misread utterance) | The reply after it is back in the right language; no durable fact changed status |

| Phase | Builds | Proof |
|---|---|---|
| 0 | Rule changes accepted; architect verdict on D1 to D7 | The records exist |
| 1 | Spec fields and fixtures; the confidence function in Home with unit tests for both worked examples | Section 6 arithmetic reproduced to two decimals |
| 2 | The fast loop: working beliefs, checks at the source, the reversibility rule, evidence written online. Names and `language` first, since they need no new model | T1 to T6, T29 |
| 3 | The salience gate and the urgent tier, with `urgent_cues` in the bot-neutral sensor interface | T22 to T28 and T30 to T35, on a real bot or camera |
| 4 | Told facts with status, and the People page actions | T14, T18, T19, T20 |
| 5 | Activity and screen-text observations; `activity_event` and `hobby`; the curiosity loop with glance, local knowledge and text lookup | T7 to T9, T11 to T13, T15, T17, T21, on a real bot or camera |
| 6 | Background consolidation: look for the opposite, replay, decay, prune | T16; T2 and T3 still pass with it on |
| 7 | `device_brand`, `taste`, `routine`, sincerity rating; fit every weight and threshold on recorded households | T10, plus measured false-positive and missed-event rates per fact type and per urgent event |

The urgent tier is phase 3 because it is the part where a delay matters most. Phases 2, 3 and 5 depend on R1 of the people design, which a parallel session is building. This note changes none of its files.

## 9. Rule changes needed, and open questions

Rule changes, listed only. Nothing was edited.

1. **People design, section 5, "No inferred facts".** Replace with D4 and the never-inferred list.
2. **Home `RULES.md` I2.** Allow an evidence entry from an observation (words and numbers, no frame, audio, transcript or screen text) to be stored on a fact record, so an observed `seen_once` fact survives a restart for its 30 days.
3. **Home `RULES.md` I1 and I5.** State that a background lookup about a thing or published work, in words that name no person, counts as "working out what is playing", within a daily budget.
4. **Home `RULES.md`, new rule.** The never-inferred list, and the rule that an unconfirmed guess is never said as a statement.
5. **Home `RULES.md` I15.** Add to the list of what named people may be told: a child handling something dangerous, and a smoke or carbon monoxide alarm heard by a sensor. Allow the evidence record of an `immediate` event (words and numbers, no frame or audio) in the admin log.
6. **Home `RULES.md` I17 and the shared limits on I9 to I17.** State that the fixed `immediate` kinds pass quiet hours and run on a companion assigned to a minor or a guest, that three of them cannot be turned off, and that the list changes only by an owner rule change.
7. **`docs/NOTIFICATIONS.md`.** Add the urgent kinds to the examples of `immediate`, and the rule that a level is set by the catalog, never by a model.
8. **`docs/THIRD-PARTY-SERVICES.md`.** Name curiosity lookups as a budgeted background class, or rule them out.
9. **`docs/PRIVACY.md` and the Home privacy page.** A row for curiosity lookups, shown while they are on.
10. **commons capability registry.** Add `curiosity_look` and `urgent_cues`.

Owner answers, 2026-12-24 (all four took the recommended option):

1. **Guesses across a restart.** A `seen_once` fact is written to disk at once as encrypted words and numbers, and deleted after 30 days if never confirmed (rule change 2).
2. **Lookups nobody asked for.** On by default: 6 text lookups a day about things and published works, words only, an admin can turn them off.
3. **Asking aloud.** The companion may ask one confirming question per person per day, only when that person is alone with it, never for sensitive kinds.
4. **Children.** Told facts only for minors; no hobby or taste is inferred for a child.

No open questions remain. Rule changes 1 to 7 still wait for the architect and the owner's approval.

Answered on 2026-12-24: urgent events at night and on a child's companion follow the notification levels in section 4 (decision D7).

Later item, not in these phases: relaying a household-chosen weather or civil alert feed through the notification system.
