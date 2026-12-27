// Voice settings (docs/SETTINGS.md Rule 3: "One card per role"). The
// `tts` role's first real settings key: `tts.voice_id` is a real, ship-
// ready slice of the "per user selection of voice" ask (Jesse,
// 2026-09-04, alongside chat mode selection) and of the "official
// included voices" item from that same session's Pocket TTS follow-ups
// note (docs/dev.md) - not the full community-voice browser/downloader
// (any HF `kyutai/tts-voices` file via a URL), which is a real, larger,
// separate gap this key doesn't attempt to close.
//
// `person` scope, not `household`: each household member hears their own
// replies in their own chosen voice, the same "a household member's own
// preference" posture ChatPage.tsx's per-message `thinking` toggle
// already takes, just persisted instead of per-message. This is the
// registry's first real `person`-scope key - lib/settings.ts's
// `parseScope`/`assertCanAccessScope` already had the person branch built
// and unexercised through the HTTP layer; this is what finally exercises
// it for real.
//
// The option list is Pocket TTS's own complete, hardcoded set of 26 named
// presets (`pocket_tts.utils.utils._ORIGINS_OF_PREDEFINED_VOICES`,
// confirmed by reading the installed package's source, 2026-09-04 -
// there is no public listing endpoint, so this list has to be copied,
// not fetched). Every name resolves to a real, non-gated `hf://` file
// Pocket TTS downloads and caches itself the first time it's used
// (confirmed live: `voice_url=vera` on a running Stack speech service
// synthesized real audio in ~1.5s including that first download).
// `default: "alba"` rather than an empty "no choice yet" sentinel:
// "alba" is Pocket TTS's own built-in fallback (`DEFAULT_VOICE_FALLBACK`),
// so sending `voice_url=alba` explicitly produces the exact same audio as
// sending no `voice_url` at all - every value this key can ever hold is a
// real, valid preset name, with nothing else needing to special-case an
// out-of-band "unset" value anywhere downstream (routes/tts.ts always has
// a real name to send).
//
// Restricting to this fixed list matters for more than UX: `select`'s
// own validation (lib/settings.ts's `validateSelectorValue`) rejects
// anything not in `range.options` at write time, which is what keeps
// this key from ever becoming an arbitrary-URL field a household member
// (or a compromised session) could point at an internal address - Pocket
// TTS's real `/tts` endpoint accepts any `http://`/`https://`/`hf://`
// URL for `voice_url`, and the speech service would
// fetch whatever it's given.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

/** The engine's own default voice (2026-10-17, VOICE-PICK-01). Follows whichever engine is speaking: Chatterbox's built-in
 * voice, Pocket's "alba". Nothing is sent to the engine for it, so it stays valid when the engine changes. */
export const VOICE_ENGINE_DEFAULT = "default";

export const VOICE_PRESET_NAMES = [
  "alba",
  "cosette",
  "marius",
  "javert",
  "jean",
  "anna",
  "vera",
  "fantine",
  "charles",
  "paul",
  "eponine",
  "azelma",
  "george",
  "mary",
  "jane",
  "michael",
  "eve",
  "bill_boerst",
  "peter_yearsley",
  "stuart_bell",
  "caro_davy",
  "giovanni",
  "lola",
  "juergen",
  "rafael",
  "estelle",
] as const;

/** HOME-12: how long Home waits after the last spoken word before it answers, in milliseconds. "1200" is the long-standing behavior. */
export const VOICE_WAIT_KEY = "voice.wait_ms";
export const VOICE_WAIT_DEFAULT_MS = 1200;

export const VOICE_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: VOICE_WAIT_KEY, scope: "person", selector: "select", range: { options: ["800", "1200", "2500", "4000"] }, default: String(VOICE_WAIT_DEFAULT_MS),
    label: "How long Home waits for you to finish",
    help: "How long Home waits after your last word before it answers. A longer wait suits slower speakers and long pauses.",
    copy: { does: "How long Home waits after your last word before it answers.", option_labels: { "800": "Quick", "1200": "Normal", "2500": "Patient", "4000": "Very patient" } },
    level: "basic", lives_in: "person.voice", honoured_by: ["home"],
  }),
  SettingsKey.parse({ key: "voice.tone_hints", scope: "household", selector: "boolean", default: false, label: "Voice tone hints", help: "Lets Home use a brief, private guess about how a spoken line sounded to shape that reply. On for an adult's robot; on other devices an admin turns it on.", level: "advanced", lives_in: "household.ai_advanced_voice", honoured_by: ["home"] }),
  SettingsKey.parse({
    key: "tts.voice_id",
    scope: "person",
    selector: "select",
    range: { options: [VOICE_ENGINE_DEFAULT, ...VOICE_PRESET_NAMES] },
    default: VOICE_ENGINE_DEFAULT,
    label: "Speaking voice",
    help: "The voice MaiPai uses when it reads its replies aloud to you. \"default\" is the voice built into the speech engine now in use.",
    level: "basic",
    lives_in: "person.voice",
    honoured_by: ["home"],
  }),
  // Voice cloning (2026-09-04, the last open Pocket TTS follow-up):
  // may need a gated checkpoint, depending on the model the Stack uses
  // runs never grew (docs/dev.md's TTS decision entry). The gate is
  // auto-approved on accepting Kyutai's terms (confirmed live,
  // 2026-09-04: `gated: "auto"`, not a manual review queue), so a
  // household can unblock cloning themselves with their own free HF
  // account - this key is that credential, not the cloning feature
  // itself (still not built - see docs/dev.md). `household` scope, not
  // `person`: one token authenticates the hub's own outbound requests,
  // the same "a household's own account, not a per-person one" shape
  // other whole-hub integrations take. `secret: true` is the first real
  // key to exercise lib/settings.ts's at-rest encryption
  // (lib/secrets.ts) - a plain text field otherwise, so this key holding
  // an actual bearer token is exactly what that encryption exists for.
  //
  // The generic PUT /api/settings route can still technically write this
  // key directly (setValue() has no per-key side-effect hook), skipping
  // the dedicated POST /api/voice/hf-token route's restartTtsBackend()
  // call - a saved value would then sit unapplied until the Stack reads
  // it. A code review (2026-09-04) flagged this; not closed, on the same accepted-risk terms `chat.model_id`
  // already documents for the identical shape (aiKeys.ts): the frontend
  // has no path to it (SettingField.tsx never renders an editable control
  // for `secret: true`), and closing it generally needs a settings-key-
  // level "side effect" hook that doesn't exist yet, a bigger change than
  // this one credential warrants.
  SettingsKey.parse({
    key: "voice.hf_token",
    scope: "household",
    selector: "text",
    default: "",
    label: "Hugging Face token",
    help: "Needed to clone a voice from a recording and to download styles that ask you to accept terms. Create a read token at huggingface.co/settings/tokens and paste it here. Voice cloning also needs the terms accepted at huggingface.co/kyutai/pocket-tts.",
    level: "advanced",
    secret: true,
    lives_in: "household.ai_advanced_voice",
    honoured_by: ["home"],
  }),
  // STT-SMARTTURN-01: the speculative start (docs/design/speculative-start-2026-11-11.md). On since 2026-11-12 after the measured trial (0.85 s faster first sound); an admin
  // setting, advanced; a minor never speculates whatever it says (lib/speculation.ts refuses by band, rule 0).
  SettingsKey.parse({
    key: "voice.speculative_start",
    scope: "household",
    selector: "boolean",
    default: true,
    label: "Start answering early",
    help: "While you are still finishing a sentence, Home begins working out its answer from what it has heard so far. If the words change, the early start is thrown away and nothing is kept. Adults only. Off until it is measured.",
    level: "advanced",
    lives_in: "household.ai_advanced_voice",
    honoured_by: ["home"],
  }),
  // HUM-22: a commitment said aloud by a confirmed adult is remembered like a typed one (OPENLOOP-01's judge decides). An admin
  // switch, on by default (owner, 2026-12-21): spoken input makes a wrong "commitment" more likely than typed input does.
  SettingsKey.parse({
    key: "voice.spoken_commitments",
    scope: "household",
    selector: "boolean",
    default: true,
    label: "Remember spoken plans",
    help: "When an adult whose voice Home has confirmed says what they will do, such as calling someone tomorrow, Home remembers it and may bring it up on the day. Never for children or teens.",
    level: "advanced",
    lives_in: "household.ai_advanced_voice",
    honoured_by: ["home"],
  }),
  // Step 3b: full-duplex voice, so a person can talk over a reply and Home adjusts as it speaks.
  SettingsKey.parse({
    key: "voice.duplex",
    scope: "household",
    selector: "boolean",
    default: true,
    label: "Full-duplex voice",
    help: "Lets a person talk over a reply and have Home adjust as it speaks. Turn it off if a device hears itself.",
    level: "advanced",
    lives_in: "household.ai_advanced_voice",
    honoured_by: ["home"],
  }),
  // The partner gate for full-duplex voice: while a reply is playing, an overlap goes through
  // lib/duplexPartner.ts's decide() before it cuts the reply or opens a new turn, so the TV and
  // other voices in the room stop stealing the floor. Same shape as voice.duplex: one household
  // switch an admin sets, on by default (owner, 2026-12-21).
  SettingsKey.parse({
    key: "voice.duplex_partner_gate",
    scope: "household",
    selector: "boolean",
    default: true,
    label: "Ignore the TV and other voices",
    help: "While Home is speaking, decides whether talk-over comes from you or from the TV and other voices in the room. When it says no, Home keeps speaking and starts no new turn. Needs full-duplex voice to be on.",
    level: "advanced",
    lives_in: "household.ai_advanced_voice",
    honoured_by: ["home"],
  }),
  // REG-02: composer-owned spoken hesitations and nonverbal cues. One
  // household setting an admin sets; a child or teen never gets a cue
  // whatever it says (chat rule 0, lib/voiceCues.ts), and the key is not
  // a per-person one so a minor has nothing to see or change.
  SettingsKey.parse({
    key: "voice.hesitations",
    scope: "household",
    selector: "select",
    range: { options: ["off", "light", "natural"] },
    default: "light",
    label: "Natural speech sounds",
    copy: {
      does: "Lets spoken replies include a light \"hmm,\" or laugh now and then.",
      options: {
        off: "Spoken replies are read exactly as written.",
        light: "A rare \"hmm,\" or laugh, at most once per reply.",
        natural: "A little more often, at most twice per reply.",
      },
      option_labels: { off: "Off", light: "Light", natural: "Natural" },
    },
    help: "Lets spoken replies include a light \"hmm,\" or a laugh now and then. The written chat never shows them, and children and teens never hear them.",
    level: "basic",
    lives_in: "household.ai_advanced_voice",
    honoured_by: ["home"],
  }),
  // COMP-16: the household's pronunciation fixes, edited in Settings, Voices. Applied to spoken text only (lib/speechPronunciations.ts).
  SettingsKey.parse({
    key: "voice.pronunciations",
    scope: "household",
    selector: "text",
    range: { value_schema: "pronunciations" },
    default: [],
    label: "Pronunciations",
    help: "Words Home says wrong, and how to say them instead. For example, say Nguyen as win. Only spoken replies change; written text stays as it is.",
    // Expert only so the generic settings areas do not draw a box for a list; Settings, Voices draws its own editor.
    level: "expert",
    lives_in: "household.voice_pronunciations",
    honoured_by: ["home"],
  }),
  // VOICE-MATCH-01: a person's own opt-in to compare their voice with their own recorded samples (spec 0.1.400).
  SettingsKey.parse({
    key: "person.voice.match",
    scope: "person",
    selector: "boolean",
    default: false,
    label: "Match my voice when I talk to Home",
    help: "When this is on, Home compares your voice with the voice samples you recorded for yourself, only to check it is really you. It never searches other people's voices, and nothing about the comparison is kept. You also need to record a few samples first.",
    level: "advanced",
    lives_in: "person.privacy",
    honoured_by: ["home"],
  }),
];
