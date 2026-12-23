// The shell's own settings (docs/plans/session-b-ui.md step 2): a
// person's appearance and their pinned-apps order. `person` scope for
// both - a per-person setting the way `persona.active_id` already is,
// never one appearance for the whole household.
import { SettingsKey } from "@maipai/spec/gen/ts/settings-key.js";

export const UI_SETTINGS_KEYS: SettingsKey[] = [
  SettingsKey.parse({
    key: "ui.show_turn_stats",
    scope: "person",
    selector: "boolean",
    default: false,
    label: "Show advanced reply stats",
    help: "Show engine timing and token details below your chat replies.",
    level: "advanced",
    lives_in: "person.chat",
    honoured_by: ["home"],
  }),
  // 2026-10-17: reasoning in chat is collapsed behind one line unless the
  // person opens it; the choice is theirs and carries across replies.
  SettingsKey.parse({
    key: "ui.reasoning_open",
    scope: "person",
    selector: "boolean",
    default: false,
    label: "Show reasoning expanded",
    help: "Open the model's reasoning under each chat reply instead of keeping it collapsed.",
    level: "advanced",
    lives_in: "person.chat",
    honoured_by: ["home"],
  }),
  // CHAT-08: what the Return key does in the chat composer. Auto follows the
  // device (a phone or touch screen adds a new line and only Send sends; a
  // computer sends on Enter and Shift+Enter adds a line); the other two
  // choices override either default. Typing with an input method never sends.
  SettingsKey.parse({
    key: "ui.enter_sends",
    scope: "person",
    selector: "select",
    range: { options: ["auto", "on", "off"] },
    default: "auto",
    label: "Enter key sends",
    help: "Choose what Enter does in the chat box. Auto sends on a computer and adds a new line on a phone.",
    copy: {
      does: "Decides whether Enter sends your message or starts a new line. Shift+Enter always adds a new line.",
      option_labels: { auto: "Automatic", on: "Enter sends", off: "Enter adds a new line" },
    },
    level: "basic",
    lives_in: "person.chat",
    honoured_by: ["home"],
  }),
  // FACE-02N: the on/off switch for FACE-02M's face-capture sounds. The
  // person at the screen is the one who hears them, so it is theirs
  // (person scope), and it is a plain boolean the generic settings
  // renderer draws under Profile, Appearance with no bespoke control.
  SettingsKey.parse({
    key: "ui.enrollment_sounds",
    scope: "person",
    selector: "boolean",
    default: true,
    label: "Enrollment sounds",
    help: "Play soft sounds during face enrollment as the camera finds your face, then a chime when a photo is taken.",
    level: "basic",
    lives_in: "person.profile",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "tours.autostart.enabled",
    scope: "person",
    selector: "boolean",
    default: true,
    label: "Start tours automatically",
    help: "A guide opens on a page's first visit when enabled. Help can open Show me around at any time.",
    copy: { does: "First visits can open a guide, and Help keeps Show me around available." },
    level: "basic",
    lives_in: "profile.appearance",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "ui.appearance",
    scope: "person",
    selector: "select",
    range: { options: ["system", "light", "dark"] },
    default: "system",
    label: "Appearance",
    help: "Light, dark, or match this device's own setting.",
    level: "basic",
    lives_in: "profile.appearance",
    honoured_by: ["home"],
  }),
  // HOME-UI-04b (2026-09-21): the seven shadcn base-color presets
  // (ui.shadcn.com/docs/theming's own current list - Neutral, Stone,
  // Zinc, Mauve, Olive, Mist, Taupe), each a full style-variant preset
  // (commons-a/ui/src/dashboard/css/globals.css), applied by
  // the shell (`useLook` in `@/shell/useLook.ts` resolves the value).
  //
  // HOME-UI-04e (2026-09-21): the default palette stopped being Home's
  // navy hex set and became the shadcndashboard template's own
  // default, byte-for-byte (owner ruling, "identical to the source") -
  // Home's former default survives as its own option, `navy`, on the
  // same mechanism as the shadcn presets above.
  //
  // LOOK-01 (2026-09-21, owner ruling): "I like the black as the
  // default, same as the shadcn dashboard example, but we should be
  // using themes and have a black theme as our default" - the default
  // is a named shadcn theme, not a Home name that hides what it is.
  // `studio` and `calm` retire from the enum: they were geometry
  // presets (a 12px tile vs. a circle) layered over this same shared
  // palette, and the template's own default geometry already matches
  // what `studio` set, so neither needs a preset of its own anymore.
  // `neutral` becomes the default - the exact palette `studio` always
  // rendered, so nothing on screen moves for anyone already on it.
  // Stored `studio`/`calm` values migrate to the new default via
  // db/migrations/0057_look_studio_calm_to_neutral.sql, not a code-
  // level fallback: lib/settings.ts's own read path decodes whatever's
  // stored with no re-validation against the current registry, so a
  // stale row would otherwise read back as a retired value forever.
  SettingsKey.parse({
    key: "ui.look",
    scope: "person",
    selector: "select",
    range: { options: ["neutral", "stone", "zinc", "mauve", "olive", "mist", "taupe", "navy"] },
    default: "neutral",
    label: "Look",
    help: "Neutral is the standard black-and-white theme, the same as shadcn's own dashboard; the rest are shadcn's other color sets; Navy is MaiPai's own.",
    level: "basic",
    lives_in: "profile.appearance",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "ui.rail_expanded",
    scope: "person",
    selector: "boolean",
    default: false,
    label: "Keep the menu open",
    help: "Show names beside the menu icons. The menu still folds away by itself in apps that have their own side panel.",
    level: "basic",
    lives_in: "profile.appearance",
    honoured_by: ["home"],
  }),
  // No selector in Home Assistant's vocabulary (docs/SETTINGS.md's
  // registry list) fits an ordered list of ids, so this is `text`
  // storing a JSON array - the same "typed, not the real thing yet"
  // posture llm.ts's role list already takes. `level: "expert"` on
  // purpose: the real editing UI is a pin/unpin gesture on each app
  // (docs/BACKLOG.md's home-screen item, step 6), not a settings page
  // text box for hand-editing JSON. Nothing reads or writes this key
  // yet - it exists so the shape is declared before the first caller,
  // the same order the five kit primitives landed in.
  SettingsKey.parse({
    key: "ui.pinned_apps",
    scope: "person",
    selector: "text",
    default: "[]",
    label: "Pinned apps (advanced)",
    help: "A JSON list of nav entry ids, in the order they should appear. Normally set by pinning an app, not by editing this directly.",
    level: "expert",
    lives_in: "profile.appearance.internal",
    honoured_by: ["home"],
  }),
  SettingsKey.parse({
    key: "ui.library_density",
    scope: "person",
    selector: "select",
    range: { options: ["comfortable", "compact"] },
    default: "comfortable",
    label: "Library density",
    help: "Controls the spacing of Library tiles and rows.",
    level: "basic",
    lives_in: "profile.appearance.internal",
    honoured_by: ["home"],
  }),
];
