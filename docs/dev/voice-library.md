# Voice library

The first Home voice library is a browser-friendly view over the existing live `kyutai/tts-voices` catalog. It includes only VCTK files with known per-speaker metadata and never performs a second catalog listing. `GET /api/voice/library` transforms the cached catalog paths into plain names and facts; previews are fetched from Hugging Face only after a person clicks a sample. Adding a voice uses the existing catalog selection route with its catalog path.

## Facts and attribution

The VCTK speaker table is copied from `data-scratch/briefs/vctk-speaker-info.txt`, from the Voice Cloning Toolkit, University of Edinburgh, [CC BY 4.0](https://datashare.ed.ac.uk/handle/10283/3443). Recordings are by the Centre for Speech Technology Research. The library displays that attribution and the licence on each voice. The source metadata supplies age, gender, accent and region; names are composed from place and gender, with age in the detail line. Unknown accent metadata is described as not recorded.

## Adding a collection

Before adding a collection, confirm its licence and provenance against `docs/design/voices-2026-10-18.md`. Add a typed metadata table, define its path-to-speaker mapping and plain labels, and extend the pure builder with fixtures for inclusion, preferred files, missing files, attribution and safe names. Do not create another catalog fetcher: derive membership from `getVoiceCatalog()`. Add preview restrictions appropriate to the collection and test that an uncatalogued path cannot be fetched.

Only CC0 and CC-BY collections are eligible. CC-BY requires attribution. Exclude non-commercial licences, any collection whose licence is unconfirmed, and recordings that identify a named real person.

Measured labels and flags-as-kit-images are later work. Current names use source metadata, and country values are plain codes and names; this first backend slice does not add measured voice traits or UI flags. Measured labels and non-English voices are the next step.

## The box

The Voices manager has one owner/admin **+ Add voice** button. Its kit flow dialog has Download, Clone and Inspired tabs in that order. Download reads `GET /api/voice/library` through the `voice-library` query, applies the same name/detail/country/language search fields as `searchVoiceLibrary`, and previews only after a person presses Play. Add posts the catalog path to `/api/voice/catalog/select` and refreshes the installed voice queries. The clone and inspired tabs reuse `AddVoiceForm` and its existing API calls. In a dev seed without network access, the library query shows the ordinary retryable error state.

Country flags use regional indicator emoji and subdivision tag sequences in `frontend/src/lib/voice/countryFlag.ts` until the kit ships its round-flag image Element (design record section 4).

## Recording and packs (VOICES-04, VOICES-05)

`ClipRecorder` (`frontend/src/apps/settings`) records with `MediaRecorder`, converts the take to a 24 kHz mono WAV (`audioBlobToWav` in `apps/people/voiceEnrollment.ts`, since the engine reads WAV, MP3 and FLAC only) and hands it to the Clone form as a file. After a clip voice is made, the form plays the proof render (the sentence the Stack renders from the new clip, `POST /api/voice/voices/:id/preview`) and waits for **Keep voice** or **Remove voice** (VOICES-04c); an Inspired voice closes at once. Voice packs are `voices/<id>/<version>` targets of the signed catalog index: `lib/voicePack.ts` lists the newest of each, `POST /api/store/voice-packs` (owner and admin) returns them with their installed state, and the existing `POST /api/store/installs/:id` installs one (`lib/voicePackApi.ts`). The catalog's `tools/src/voices.ts` rejects NC and ND licences, a missing attribution line and a named person without a consent file. Starter voices come from the Stack pack `starter-voices` (`backend/src/speech/starterVoices.ts` in the Stack) and are listed only after their listening gate passes. Until the Stack lists the part, the Voice tab of Settings, AI and models shows a plain "Not ready yet" row for Starter voices with no button (`AiToolParts.tsx`, VOICES-02b3); once listed it is an ordinary install row.

## Voice sources and the voice library pack (VOICES-10)

Every browsable voice is one `VoiceLibraryEntry` (commons `spec` 0.1.552, `schemas/voice-library-entry.schema.json`): a plain name, gender, language, country, accent with a `verified` flag, tone tags, source id and corpus, licence and attribution, a clip address and how to render it (`clip` or `engine_preset`). The browser (`AddVoiceBox.tsx`, `lib/voice/voiceLibraryFilter.ts`) reads only this shape.

**The seam** is `backend/src/lib/voiceSources/`. A `VoiceSource` has an `id` (the prefix of its entry ids), `list()` (entries in the shared shape) and `clip(id)` (audio). `listVoiceLibrary()` merges every source, validates each row against the spec schema, fills `clip.url` (`/api/voice/library/sample?path=<id>`), sorts recommended voices first and drops a bad or repeated row; a source that cannot list (VCTK offline) is skipped. It sits in Home, not the Stack, because the packaged clips install into Home (VOICES-05) and the Stack keeps no voice store (household-voices design note, decision 1). Two adapters exist: `vctkSource.ts` (the old VCTK library, mapped, behavior unchanged) and `packSource.ts` (every installed `voice` package whose `voices.json` rows carry a `clip`). Engine presets and household clips are not adapters yet: they have their own lists and need none to browse; `render.kind: "engine_preset"` is in the shape for when they do.

**Routes.** `GET /api/voice/library` returns `entries` and `sources` (filters: `q`, `gender`, `country`, `tone`) plus the older VCTK-only `voices` and `attribution` for existing callers. `GET /api/voice/library/sample?path=<entry id>` serves the clip. `POST /api/voice/catalog/select` with an entry id from a package makes the clip a normal `HouseholdVoice` through `saveClonedVoice` (the same call a recording uses), reusing the record when it exists, then sets the person's voice. There is no second store and no second clone path.

**Recommended.** An entry's `recommended` flag comes from the package manifest (the `recommended` list in the source descriptor, built into `voices.json`). Changing the four provisional voices is a manifest edit and a new package version, never a code change.

**Adding a source.** In the catalog repo, add `tools/voice-sources/<corpus>/source.json` (where the clips are, how its label table reads, accent groups, recommended ids) and the corpus's `measured.json` (gender, tone tags and accent check per clip), then run `bun run src/voice-library.ts <source.json> <corpus checkout> voices/<package>` in `tools/`. Home needs no change: the package installs through VOICES-05 and its rows list. `bun run check` rejects a repeated name, a name that repeats part of the speaker id, a missing clip and a size mismatch. A corpus whose labels need another reader than the markdown table adds one parser in `tools/src/voice-library.ts`.

**Names and accents.** Names are built from tone, accent and gender ("Warm, calm - US woman"), unique by a number, never a file id or a reader's name; the corpus and speaker id show only in the Source view. Accent comes from the corpus's own label, checked with CommonAccent; when the two disagree or the check is unsure the voice stays, marked `verified: false` and shown as "Accent unverified". Gender and tone come from measured pitch, pace and brightness (`tools/voice-sources/voice-zero/measure/`), not from names. Voice-Zero's README says its accent labels are often guesses.
