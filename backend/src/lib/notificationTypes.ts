// The declared-notification registry (2026-09-05, lib/notifications.ts's
// own header). getmaipai/.github/docs/NOTIFICATIONS.md: "A package or
// core declares each notification: id, level..., audience..., a plain-
// language template, optional actions[], a default channel set, and a
// privacy flag." Core's own declarations live here, one array, the same
// "one definition, one place" shape settings/coreKeys.ts already uses for
// settings keys. A package's own declaration is a real, deliberately
// deferred extension point (see lib/notifications.ts's header) - nothing
// here stops one from registering its own entries the same way once a
// real bundled package needs to.

/** getmaipai/.github/docs/NOTIFICATIONS.md's three levels, verbatim. */
export type NotificationLevel = "immediate" | "time_sensitive" | "passive";

/** The org doc's audience list is "a person, the household, admins,
 * parents of a child." `person`, `household`, and `admins` are exact.
 * `adults` includes every adult, including admins, and stands in for
 * "parents of a child" until Person gains a real parent/guardian link
 * (no such relationship exists in spec/schemas/person.schema.json). */
export type NotificationAudience = "person" | "household" | "adults" | "admins";

export interface NotificationType {
  id: string;
  /** In-app destination. `null` explicitly means this notice has no result to open. */
  link: string | null;
  /** Required when `link` is null: why no screen shows the thing this notice names (tests/noticeLinks.test.ts enforces 20+ characters). */
  noLinkReason?: string;
  level: NotificationLevel;
  audience: NotificationAudience;
  /** `{var}` placeholders, filled in by lib/notifications.ts's trigger(). */
  template: string;
  /** Delivered no matter what a person's own settings say - the org doc's
   * own example ("out of disk space"), and the one already-real case
   * this repo has: a safety-flagged turn for a parent (CLAUDE.md's Safety
   * invariants: "Child-safety protections... are non-removable"). A
   * `false` type gets real settings-key toggles in
   * settings/notificationKeys.ts; a `true` one gets none - there is
   * nothing for a person to turn off. */
  configurable: boolean;
  /** HOME-02: a notice the household speaks. It carries no companion name or sender, opens with the household's family name when one is set,
   * and follows each adult's own dial (off mutes it) and quiet hours. */
  householdVoice?: boolean;
  /** Declaration-only privacy classification. Missing manifest values are
   * normalized to private so no caller can accidentally infer openness. */
  privacy?: boolean;
  /** CODE-NOTIFY-02: whether a delivery of this type may wake a person's closed browser (the empty closed-app push). Absent means true, so every
   * type that pushed before still pushes; a type opts out only with an explicit `false`. */
  closedPush?: boolean;
  /** Channels used when a recipient has no reachable override - always
   * for a non-configurable type, the starting point for a configurable
   * one before per-person preferences narrow or widen it. */
  defaultChannels: readonly NotificationChannel[];
  /** Whether the shell's NotificationBell fires a Toast when this type
   * arrives (in addition to the badge and the pending list, which every
   * type always gets). Declared once here, carried on the delivery view,
   * and read by the frontend - a package-declared type (via its
   * manifest) carries no `toast` field and is treated as `true`, since
   * toasting is the least surprising default for a notification a
   * package chose to fire at all. */
  toast: boolean;
}

export type NotificationChannel = "in_app" | "telegram" | "bark" | "robot";
function isDeliveredChannel(channel: string): channel is NotificationChannel {
  return channel === "in_app" || channel === "telegram" || channel === "bark" || channel === "robot";
}

// `in_app` (the pending list / thirty-day center) is deliberately never
// gated by a per-type toggle: it is also the audit record ("visible
// after the fact" in the org doc), so turning it off would mean turning
// off the household's own history of what happened, not just muting a
// ping. Every type - configurable or not - always gets it.
export const NOTIFICATION_TYPES: readonly NotificationType[] = [
  { id: "youtube.exit_resting", link: null, noLinkReason: "The Connections settings page that shows YouTube routes has no address in the route list yet.", level: "time_sensitive", audience: "admins", template: "YouTube: {exit} is resting until {until}.", configurable: false, defaultChannels: ["in_app"], toast: true },
  { id: "youtube.exit_changed", link: null, noLinkReason: "The Connections settings page that shows YouTube routes has no address in the route list yet.", level: "passive", audience: "admins", template: "YouTube {job} moved to {exit}.", configurable: false, defaultChannels: ["in_app"], toast: true },
  { id: "youtube.channel_uploads", link: "/apps/video", level: "passive", audience: "person", template: "{channel} added: {titles}.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "camera.alert", link: null, noLinkReason: "No screen lists camera events; showing one would expose a person's activity to whoever opens it (rule 6a), so the line itself says what was seen.", level: "time_sensitive", audience: "person", template: "{text}", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "house.sound_event", link: null, noLinkReason: "No screen lists sound events; the house page only controls lights and switches, and an event list would expose activity (rule 6a).", level: "passive", audience: "adults", template: "{device} heard something.", configurable: true, privacy: true, defaultChannels: ["in_app"], toast: true },
  // Rule A5: the safety notice carries no class and no label, and rings through quiet hours.
  { id: "house.sound_event_alarm", link: null, noLinkReason: "The alarm line is the whole message; no screen shows sound events and an event list would expose activity (rule 6a).", level: "time_sensitive", audience: "adults", template: "Something may be wrong, check the room.", configurable: true, privacy: true, defaultChannels: ["in_app"], toast: true },
  // PERCEPT-37 (rules I15 and I16): what a sensor Home Assistant already reports says. The text arrives ready-made from lib/careNotices.ts.
  { id: "house.care_sensor", link: null, noLinkReason: "The notice text carries the reading; no screen lists care sensor events and one would expose activity (rule 6a).", level: "time_sensitive", audience: "adults", template: "{text}", configurable: true, privacy: true, defaultChannels: ["in_app"], toast: true },
  { id: "house.person_seen", link: null, noLinkReason: "The notice text says who was seen; no screen lists sightings and one would expose a person's activity (rule 6a).", level: "time_sensitive", audience: "adults", template: "{text}", configurable: true, privacy: true, defaultChannels: ["in_app"], toast: true },
  // CL-URGENT (continual learning "Notification levels", decision D7): the fixed list of urgent kinds, and only these may be `immediate`.
  // Each line is a fixed template of the kind, the person and the place. It never carries what was said, shown or heard (discretion D19).
  { id: "urgent.smoke", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "A smoke or carbon monoxide alarm may be sounding in {area}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.child_danger", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "{who} may be handling something dangerous in {area}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.fall", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "{who} may have fallen in {area} and has not answered.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.crying", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "{who} may be crying in {area} and no adult is near.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.stranger", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "Someone unfamiliar was seen at {area}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.stranger_quiet", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "time_sensitive", audience: "adults", template: "Someone unfamiliar was seen at {area}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.self_harm", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "{who} may be thinking of harming themselves. Please check in with {who}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.injury", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "immediate", audience: "adults", template: "{who} may be hurt in {area}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "urgent.unlisted", link: null, noLinkReason: "The line states the kind and who in full and never the content; no screen lists urgent events for others (rule 6a).", level: "passive", audience: "adults", template: "Home noticed something that is not on the urgent list in {area}.", configurable: false, privacy: true, defaultChannels: ["in_app", "telegram"], toast: true },
  { id: "storage.disk_warning", link: "/settings/system/storage", level: "passive", audience: "admins", template: "{title}", configurable: false, defaultChannels: ["in_app"], toast: true },
  // INITIATIVE-01: a robot offer nobody answered in time lands here once, so the item is not lost.
  // The body never carries the prepared text, only the plain line the robot would have said.
  {
    id: "robot.offer_missed",
    link: null, noLinkReason: "The line is the whole message; there is no screen holding missed offers.",
    level: "passive",
    audience: "person",
    template: "{line}",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: false,
  },
  { id: "robot.battery_low", link: "/settings/devices/robots", level: "passive", audience: "person", template: "{robot}'s battery is low. Plug it in.", configurable: false, defaultChannels: ["in_app"], toast: false },
  { id: "robot.notice", link: "/settings/devices/robots", level: "passive", audience: "person", template: "{robot} has something to tell you.", configurable: false, defaultChannels: ["in_app"], toast: false },
  {
    id: "robot.offline",
    link: null, noLinkReason: "The line names the robot and its offline time; no screen has a per-robot status to open.",
    level: "passive",
    audience: "admins",
    template: "{name} has been offline for 10 minutes.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "people.guests_without_controls",
    link: "/settings/people-safety/people",
    level: "passive",
    audience: "admins",
    template: "Guests with no controls chosen: {count}. They are on child controls until you choose. Check them in Settings, People and safety.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: false,
  },
  {
    id: "engines.chat_engine_changed",
    link: null, noLinkReason: "The line states the change in full; there is no screen history of these switches.",
    level: "passive",
    audience: "admins",
    template: "Chat was switched from {from} to {to} with an assistant key.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: false,
  },
  {
    id: "safety.alarm",
    link: null, noLinkReason: "The alarm line is the whole message and must not point at a screen listing a person's activity (rule 6a).",
    level: "immediate",
    audience: "adults",
    template: "Safety alarm: {kind} in {area}.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "safety.alarm_dismissed",
    link: null, noLinkReason: "The line states the hold in full; no screen lists dismissed alarms and one would expose activity (rule 6a).",
    level: "passive",
    audience: "adults",
    template: "The safety alarm in {area} was held for 15 minutes.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: false,
  },
  // The org doc's own worked example ("a safety-flagged turn for a
  // parent" under `immediate`) and a real, previously-unrealized gap:
  // safety.ts's evaluateSafety() has computed `notify_parent` since it
  // was written, and until this, the only place it went was a console
  // log line (the retired turn engine never read it). CLAUDE.md's Safety
  // invariants make this non-configurable by design, not by omission:
  // "no admin setting... may disable or weaken" a child-safety
  // protection, and a parent losing visibility into a flagged
  // conversation is exactly that.
  {
    id: "safety.flagged_turn",
    link: null, noLinkReason: "A flagged conversation is never opened from a notice; admins cannot read a person's chat details (rule 6a).",
    level: "immediate",
    audience: "adults",
    template: "{childName}'s conversation was flagged ({categories}) and may need your attention.",
    configurable: false,
    defaultChannels: ["in_app", "telegram"],
    toast: true,
  },
  // AGECHECK: the finished-picture and finished-video safety check withheld something that may show a child in a sexual
  // situation. Non-configurable like the other child protections. The body names the person and the kind, never the
  // prompt, the image or the verdict; the details are one log line with a hash of the prompt.
  {
    id: "safety.picture_withheld",
    link: null, noLinkReason: "Nothing was shown or kept, so there is no result to open (rule 6a).",
    level: "immediate",
    audience: "adults",
    template: "The safety check stopped a {kind} that {personName} asked for. Nothing was shown and nothing was kept.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // The owner's decision on 2026-09-14: on by default, with no switch per
  // child or per household. The body never carries the child's words, the
  // topic, the reply or a transcript link; the record keeps the child id,
  // the turn id for dedupe, the policy version and the coarse result, never
  // the safety result.
  {
    id: "child.worrying_conversation",
    link: null, noLinkReason: "The conversation stays private to the child (rule 6a), so the notice points at no screen.",
    level: "time_sensitive",
    audience: "adults",
    template: "{childName} had a conversation that seemed to weigh on them. A check-in may help.",
    configurable: false,
    defaultChannels: ["in_app", "telegram"],
    toast: true,
  },
  {
    id: "model.download_ready",
    link: "/settings/ai-media/models",
    level: "time_sensitive",
    audience: "adults",
    template: "{modelName} finished downloading and is ready to use.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "model.download_failed",
    link: "/settings/ai-media/models",
    level: "time_sensitive",
    audience: "adults",
    template: "{modelName} failed to download: {error}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // ROBUST-01: the Stack restarted an engine that stopped, or itself stopped.
  // One line each, in plain words, for the admins; the Repairs item and the
  // Status page carry the rest.
  {
    id: "stack.engine_healed",
    link: null, noLinkReason: "The line states what was repaired in full; there is no screen history of repairs.",
    level: "passive",
    audience: "admins",
    template: "{text}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: false,
  },
  {
    id: "stack.restarting",
    link: null, noLinkReason: "The line states the restart in full; there is no screen showing restart events.",
    level: "time_sensitive",
    audience: "admins",
    template: "{text}",
    configurable: true,
    defaultChannels: ["in_app", "bark"],
    toast: true,
  },
  {
    id: "host-guard-restarted",
    link: null, noLinkReason: "The line states the restart in full; there is no screen showing host guard events.",
    level: "time_sensitive",
    audience: "admins",
    template: "{text}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // Session F (platform and trust), step 1: the Health/Repairs surface.
  // Only `error`-severity issues fire this (lib/issues.ts's raiseIssue());
  // `info` and `warning` sit on GET /api/repairs for a person to notice on
  // their own, the same "immediate is rare, most things are time_sensitive
  // or passive" posture the org doc asks for.
  {
    id: "media_time_up",
    link: null, noLinkReason: "The line says what happened; the person's screen time limit is changed from the household settings the admin already knows.",
    level: "passive",
    audience: "admins",
    template: "{name}'s daily screen time ran out. You can add more minutes for today.",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: false,
  },
  {
    id: "repairs.new",
    link: "/repairs",
    level: "time_sensitive",
    audience: "admins",
    template: "{title}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "repairs.still_open",
    link: "/repairs",
    level: "time_sensitive",
    audience: "admins",
    template: "Still not fixed: {title}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // SEARCH-HEALTH-01 (docs/dev.md, 2026-09-24): "the admin gets a
  // notification when search goes down and again when it recovers" -
  // built generically in `lib/issues.ts`'s `resolveIssue()`, on the
  // exact symmetric transition `repairs.new` above already fires on,
  // so every existing error-severity issue source gets a recovery
  // notification too, not only search health.
  {
    id: "repairs.resolved",
    link: "/repairs",
    level: "time_sensitive",
    audience: "admins",
    // Callers pass complete plain-language copy through the same declared
    // Repairs event, so a source can say what recovery means in its context.
    template: "{title}",
    // false, not true like repairs.new: a matching Telegram toggle
    // needs a settings key, and that key is a shared-spec record
    // (commons's own spec/settings/keys.json) - out of scope for this
    // item to bump the pin over (the gate's own settings-registry-drift
    // check refused the first cut that tried). In-app fulfills "the
    // admin gets a notification" either way; named here rather than
    // silently left mismatched with repairs.new.
    configurable: false,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // The memory judge (step 6, session-a-intelligence.md: "one
  // memory.updated notification per run that wrote something"). `person`
  // audience, not `household` or `adults`: what the judge extracted came
  // from THIS person's own turn, the same actor lib/memoryJudge.ts's
  // remember()/supersede() calls already write as. `passive` (not
  // `time_sensitive`): nothing needs attention right now, it's a record
  // of what got remembered - the in_app pending list is where this is
  // meant to be noticed, whenever a household member next looks.
  // `configurable`: a household that finds "I remembered: ..." noisy can
  // turn it off without losing anything - unlike safety.flagged_turn,
  // there is no invariant here that requires it stay on.
  {
    id: "memory.updated",
    link: "/settings/privacy-memory/memories",
    level: "passive",
    audience: "person",
    template: "I remembered: {summary}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: false,
  },
  // MEM-09: one gentle follow-up a day about something the person said they would do. Passive, private, never configurable per channel; the person's own switch is `memory.follow_through.enabled`.
  { id: "memory.follow_through", link: "/settings/notifications", level: "passive", audience: "person", template: "{lead}Last time you mentioned {thing}. How is it going?", configurable: false, privacy: true, defaultChannels: ["in_app"], toast: false },
  { id: "memory.quiet_off", link: "/settings/privacy-memory/memories", level: "passive", audience: "person", template: "Memory saving is off because you removed several things it learned. Turn it back on in Memory settings.", configurable: false, defaultChannels: ["in_app"], toast: false },
  // The judge's own other terminal outcome (memoryJudge.ts's poison
  // guard: MAX_JUDGE_ATTEMPTS parse failures give up on a turn for
  // good, judge_status -> "failed"), fired once, the moment that
  // transition happens - the exact 1:1 backend counterpart to
  // chatMemoryChip.tsx's own "failed" chip, which already renders for
  // this state but had no notification behind it. Deliberately NOT
  // fired for the far more common "judged, nothing worth remembering"
  // outcome (judge_status "done", zero facts written): the chip's own
  // header comment records Jesse's 2026-09-13 ruling that a person
  // should see something only when it actually happened, and "nothing
  // to remember" is the overwhelming majority of turns, not an event -
  // notifying on every one of those would be pure noise. `passive`/
  // `toast: false`, matching `memory.updated`'s own posture: this is a
  // record to find later, not something urgent.
  {
    id: "memory.judge_failed",
    link: "/settings/privacy-memory/memories",
    level: "passive",
    audience: "person",
    template: "I had trouble remembering something from our conversation.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: false,
  },
  // Step 7 (session-f-platform-and-trust.md): "the band change on a
  // birthday with its passive notification" - lib/personLifecycle.ts's
  // scheduled sweep fires this once a child/teen's age crosses 13 or 18.
  // `passive`, not `time_sensitive`: nothing needs a parent's action,
  // it's a record of something that happened on its own.
  {
    id: "person.band_changed",
    link: null, noLinkReason: "The line states the automatic change in full; there is no screen history of band changes.",
    level: "passive",
    audience: "adults",
    template: "{displayName} is now old enough to be a {newRole} - their profile band updated automatically.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // Issues #35/#47 (a code review of that fix, 2026-09-06, found this
  // sweep was the one path that could still produce a credential-free
  // adult - see personAuthMethods.ts's ROLE_REQUIRES_CREDENTIAL). Held at
  // their current band rather than promoted, so this IS something an
  // adult needs to act on (set them a PIN, password, or passkey, then
  // promote them by hand) - `time_sensitive`, not passive, unlike
  // person.band_changed above.
  {
    id: "person.adult_band_held_needs_secret",
    link: null, noLinkReason: "The line says what to set up; the profile step is reached from the person's own sign-in settings, not one fixed screen.",
    level: "time_sensitive",
    audience: "adults",
    template: "{displayName} is old enough to be an adult, but needs a PIN, password, or passkey set before they can be promoted.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // Step 7: the approval queue (plan's "Ask to Install, Ask to Browse").
  // `time_sensitive`, not `passive`: a child or teen is waiting on this
  // decision, unlike person.band_changed above which reports something
  // already done.
  {
    id: "approvals.requested",
    link: "/activity",
    level: "time_sensitive",
    audience: "adults",
    template: "{displayName} is asking: {summary}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "jobs.admin_stopped",
    link: "/activity",
    level: "time_sensitive",
    audience: "person",
    template: "An admin stopped this job.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // Step 8: "a failure raises a Repairs item and two in a row notify
  // admins" (2.5). A single failure only sits on the Repairs list
  // (lib/backup.ts raises it at severity "warning", which - per Issue's
  // own schema comment - never auto-fires repairs.new); this is the
  // explicit escalation lib/backup.ts triggers by hand once the same
  // target has failed twice in a row, since raiseIssue()'s own "new open
  // error" gate does not fire on a severity change to an already-open row.
  {
    id: "backups.target_failing",
    link: "/settings/system/storage",
    level: "time_sensitive",
    audience: "adults",
    template: "Backups to {target} have failed {count} times in a row: {message}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // Step 10: "a digest-level notification at most once a day" - the
  // daily core job's own cadence already satisfies "at most once a day"
  // without extra dedup logic here; `passive` (not time_sensitive) since
  // an available update is never urgent the way a failing backup is.
  {
    id: "updates.available",
    link: "/updates",
    level: "passive",
    audience: "adults",
    template: "MaiPai Home {version} is available.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // HOME-STACK-03 declares these four adult-facing engine notifications
  // in the `engines.` namespace, apart from `updates.` (Home's own updater).
  // All four are `time_sensitive`: a Stack that updated, failed to
  // update, or has an open warning/critical item is something an admin
  // should see soon, but none is urgent the way a safety flag or a
  // failing backup is, and none is `immediate`. All `adults` audience:
  // engine state is a household-admin concern, no one else in the house
  // acts on it. All `configurable: true` so a household that finds them
  // noisy can turn them off - unlike safety.flagged_turn, there is no
  // invariant here that requires them stay on.
  {
    id: "engines.update_available",
    link: "/updates",
    level: "time_sensitive",
    audience: "adults",
    template: "An update is available for {name}: {version}.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "engines.update_applied",
    link: "/updates",
    level: "time_sensitive",
    audience: "adults",
    template: "{name} updated to {tag}.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "engines.update_failed",
    link: "/updates",
    level: "time_sensitive",
    audience: "adults",
    template: "{name} could not update: {reason}.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "engines.problem",
    link: null, noLinkReason: "The line carries the problem and its fix in full; no single screen matches every kind of problem.",
    level: "time_sensitive",
    audience: "adults",
    template: "Problem: {title}. {fix}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  {
    id: "browser.needs_you",
    link: "/browser",
    level: "time_sensitive",
    audience: "admins",
    template: "A browser step is waiting for you.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // PROJECT-START-01 (docs/plans/harness-turns-and-projects-2026-09-26.md,
  // "What the person sees": "Completion posts the artifact into the
  // thread and sends a notification"). `person` audience, not `household`
  // or `adults`: a project belongs to whoever asked for it, the same
  // reasoning `memory.updated` above already carries. `time_sensitive`
  // (not `passive`): the household is often waiting on this the way they
  // wait on a timer or a download, not just noting it for later.
  // `configurable`: a household that starts a lot of projects can turn
  // the pings off without losing the artifact itself, which is always in
  // the thread either way.
  {
    id: "project.done",
    link: "/chat",
    level: "time_sensitive",
    audience: "person",
    template: "{title} is ready.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // CODE-NOTIFY-01 (docs/design/code-app-refresh-2026-11-21.md section 3): the three Code notifications. `person` audience: a session belongs to
  // its owner. The line never names the session, repository or message (rule 6a: those stay in the person's own record); the page it opens does.
  // The Telegram toggles are the spec's `notifications.coding.*.telegram` keys.
  { id: "coding.needs_you", link: "/chat?kind=workspace", privacy: true, closedPush: true, level: "time_sensitive", audience: "person", template: "A coding session is waiting for your answer.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "coding.session_done", link: "/chat?kind=workspace", privacy: true, closedPush: true, level: "passive", audience: "person", template: "A coding session finished its work.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // CODE-NOTIFY-03: a session stopped with a problem (the turn failed, the worker died, a limit stopped it). Never raised for a stop the person asked for.
  // The line names no session, repository, path or error text (rule 6a); the page it opens does.
  { id: "coding.session_failed", link: "/chat?kind=workspace", privacy: true, closedPush: true, level: "time_sensitive", audience: "person", template: "A coding session stopped with a problem. Open it to see what happened.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // W3-D: someone answered a message this person sent. The line names no sender and no subject (rule 6a: those stay in the person's own mail
  // record). `passive`, `toast: true` and `defaultChannels: ["in_app"]` match coding.session_done exactly; nothing sends it yet.
  { id: "task.finished", link: "/chat", level: "passive", audience: "person", template: "A task you scheduled has run.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // LIST-CHECKOFF-01: fixed words and the list's title only; never the item or who did it.
  { id: "list.checked_off", link: "/reminders", level: "passive", audience: "person", template: "Someone checked off an item on {list}.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // PRICEWATCH-01: the two things a price watch tells its owner.
  { id: "task.failed", link: "/scheduled", level: "passive", audience: "person", template: "A scheduled task did not run. Open Scheduled to check it.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "watch.triggered", link: "/scheduled", level: "passive", audience: "person", template: "{label} is now {price}.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "watch.stuck", link: "/scheduled", level: "passive", audience: "person", template: "The price of {label} could not be read three times in a row.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "personal_watch.found", link: "/chat", level: "passive", audience: "person", template: "Your watch found a match: {finding}", configurable: false, defaultChannels: ["in_app"], toast: true },
  { id: "personal_watch.auth", link: "/settings/account/connected-accounts", level: "passive", audience: "person", template: "Your personal watch stopped because its account needs to be linked again.", configurable: false, defaultChannels: ["in_app"], toast: true },
  { id: "personal_watch.error", link: "/settings/account/connected-accounts", level: "passive", audience: "person", template: "A watch could not check: {next}", configurable: false, defaultChannels: ["in_app"], toast: true },
  // ERRAND-01: fixed words, no goal or choice in the alert.
  { id: "errand.question", link: "/companions", level: "time_sensitive", audience: "person", template: "An errand has a question for you.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "errand.done", link: "/reminders", level: "passive", audience: "person", template: "An errand is finished.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "errand.stopped", link: "/reminders", level: "passive", audience: "person", template: "An errand stopped before it finished.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // HOME-02: the same three things for a task started for the family. Fixed words, no goal or choice (rule 6a); one notice per adult, in the
  // household's voice (no companion name). `householdVoice` also puts the household dial (`update`) in front of all three.
  { id: "errand.household_question", link: "/activity", level: "time_sensitive", audience: "person", template: "A family task has a question for you.", configurable: true, defaultChannels: ["in_app"], toast: true, householdVoice: true },
  { id: "errand.household_done", link: "/activity", level: "passive", audience: "person", template: "A family task is finished.", configurable: true, defaultChannels: ["in_app"], toast: true, householdVoice: true },
  { id: "errand.household_stopped", link: "/activity", level: "passive", audience: "person", template: "A family task stopped before it finished.", configurable: true, defaultChannels: ["in_app"], toast: true, householdVoice: true },
  { id: "mail.reply_arrived", link: "/chat", level: "passive", audience: "person", template: "A reply came in to a message you sent.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // CALENDAR-CLASH: two timed events on this person's calendar overlap. Fixed words, no title, person or time (rule 6a); the
  // details live in the person's own calendar. `time_sensitive`: a clash is something to resolve soon, not a record for later.
  { id: "calendar.soon", link: "/", level: "time_sensitive", audience: "person", template: "Something on your calendar starts soon.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "calendar.clash", link: "/", level: "time_sensitive", audience: "person", template: "Two things on your calendar overlap.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // W3-B part 1: a scheduled mail check stopped working, so its owner is told what to do about it
  // (lib/accounts/proactiveScheduler.ts). Same posture as coding.needs_you: `time_sensitive`, `person`
  // audience, in-app only, and `configurable: true` like coding.needs_you itself (the `notifications.<id>.telegram`
  // toggle key for this id is a settings-registry change; declaring it configurable here is what lets that key attach
  // when it lands). `{mailbox}` is the account's own label - the one thing this line may name; the provider's error
  // text stays out of it (rule 6a).
  { id: "proactive.check_failed", link: "/settings/account/connected-accounts", level: "time_sensitive", audience: "person", template: "Home could not check {mailbox}. Open Settings, Account, Connected accounts, and sign in to it again.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // TIER-LEASE-04 (docs/design/tier-lease-2026-11-22.md sections 5 and 6, S6): the one away-notification of the shared tier lease: the holder was released for a waiting job while on
  // another page. Kinds only, no person, title or id (rule 6a); the notice line (backend/src/lib/tierLeaseCopy.ts) says the same words when they are back on the page.
  { id: "tier_lease.released", link: null, noLinkReason: "The same words show on the page the person is on when they return; there is no separate screen for a released lease.", level: "passive", audience: "person", template: "Max was released so a waiting job could run. It switches back when you type.", configurable: true, defaultChannels: ["in_app"], toast: true },
  { id: "coding.workspace_expiring", link: "/apps/code", level: "time_sensitive", audience: "person", template: "A deleted coding session will be removed soon. Restore it from Trash to keep it.", configurable: true, defaultChannels: ["in_app"], toast: true },
  // The design record's own "a failed step fails honestly... offers
  // retry" - the notification side of that: the person is told it didn't
  // finish, in plain words, the same moment the failed artifact (post.ts)
  // lands in the thread.
  {
    id: "project.failed",
    link: "/chat",
    level: "time_sensitive",
    audience: "person",
    template: "{title} didn't finish: {reason}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // NOTIFY-SHARE-01 (docs/plans/people-profile-2026-09-26.md, "Notified
  // on sharing, no subscribing at all"): lib/shares.ts's createShare()
  // fires one of these two the moment a share pointer is actually
  // created - never on the idempotent "already shared with this target"
  // return path. `person` when `to` names someone directly - the exact
  // audience reasoning `memory.updated` above already carries (this is
  // about something that just happened involving them specifically).
  // `household` when `to` is the literal "household" - the first core
  // type to use this audience; resolveRecipients() in lib/notifications.ts
  // already has the branch (`everyone`, no filtering), it just had
  // nothing wired to it yet. `passive`/`toast: false`/`defaultChannels:
  // ["in_app"]` all match `memory.updated`'s own posture exactly: a
  // share is a record to notice next time someone looks, not urgent
  // enough to toast over. `configurable: true` so a household that finds
  // shares noisy can turn either one off independently, the same
  // `notifications.<id>.telegram` per-type key shape every other
  // configurable type already uses - registering that key for these two
  // ids is a settings-registry change (a commons spec pin bump, see
  // settings/notificationKeys.ts's own header), out of this item's scope
  // on purpose; declaring `configurable: true` here is what lets that
  // key attach the moment it's added, with no code change on this side.
  {
    id: "file.shared_with_you",
    link: "/files",
    level: "passive",
    audience: "person",
    // `{kindPhrase}` is a pre-built, grammatical phrase ("a photo", "an
    // audio clip"), not the raw File.kind enum value - lib/shares.ts's
    // own notifyShareCreated() builds it once there so this template
    // stays a plain string replace, the same as every other template
    // here, instead of needing article logic of its own.
    template: "{fromDisplayName} shared {kindPhrase} with you.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: false,
  },
  {
    id: "file.shared_with_household",
    link: "/files",
    level: "passive",
    audience: "household",
    template: "{fromDisplayName} shared {kindPhrase} with the household.",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: false,
  },
  // ACCT-UI-01a: a linked mail/calendar account whose secret was refused on use. `person` audience: the account belongs to
  // whoever linked it, the same reasoning `memory.updated` above already carries. The line names only the label and where to
  // fix it; it never names the provider's error or the secret.
  {
    id: "account.failing",
    link: "/settings/account/connected-accounts",
    level: "time_sensitive",
    audience: "person",
    template: "{label} could not sign in. Open Settings, Account, Connected accounts to link it again.",
    configurable: false,
    privacy: true,
    defaultChannels: ["in_app"],
    toast: true,
  },
  // BRIEF-READONLY-01: the two ends of a read-only account brief, one notice either way. `person` audience: the
  // brief is read out of this adult's own linked accounts into their own chat, the same reasoning `memory.updated`
  // above already carries. `passive`/`toast: false`/`defaultChannels: ["in_app"]`: a short note to pick up next time
  // they look, never something urgent; Telegram only for an adult who opted in.
  // `configurable: true` so a household that finds the morning note noisy can turn it off; as with the `file.*`
  // types above, the `notifications.<id>.telegram` toggle key for these ids is a settings-registry change, and
  // declaring them configurable here is what lets that key attach when it lands.
  {
    id: "brief.ready",
    link: "/chat",
    level: "passive",
    audience: "person",
    template: "{text}",
    configurable: true,
    defaultChannels: ["in_app"],
    toast: false,
  },
  // HOME-04: a teen's read-only morning brief. `person` audience and only ever sent with `recipientId` set to the teen; its text is
  // built from the teen's own reminders, to-dos, creations and weather (never mail), so it needs none of the adult checks that brief.ready has.
  // In app only and not configurable: no Telegram or Bark channel is ever attached to it.
  {
    id: "brief.teen",
    link: "/chat",
    level: "passive",
    audience: "person",
    template: "{text}",
    configurable: false,
    privacy: true, // a teen's to-dos and reminders: a speaker or robot shows only that a notice is waiting, never the lines
    defaultChannels: ["in_app"],
    toast: false,
  },
  {
    id: "brief.failed",
    link: "/chat",
    level: "passive",
    audience: "person",
    template: "{text}",
    configurable: false,
    defaultChannels: ["in_app"],
    toast: false,
  },
] as const;

for (const type of NOTIFICATION_TYPES) {
  if (!Object.hasOwn(type, "link")) throw new Error(`Notification type ${type.id} must declare link or null`);
}

// session-d-packages-and-store.md step 2: a package's own manifest
// `notifications[]` (spec/schemas/manifest.schema.json) carries the same
// fields as NotificationType above, so a package can declare a real,
// dispatchable type without this file knowing about the package at all -
// the one addition wave-2.md's contract asks D to make here, nothing else
// in this file touched. Keyed by id in a separate map rather than pushed
// into NOTIFICATION_TYPES itself, since that array is a `const` literal of
// core's own hand-written types; getNotificationType() below checks both.
const packageNotificationTypes = new Map<string, NotificationType>();

/** A manifest's own `notifications[]` entry (spec/gen/ts/manifest.ts):
 * same fields as NotificationType, snake_cased per the spec's own
 * convention (every other manifest field is: `min_role`, `data_sources`,
 * ...), NOT the same type as NotificationType itself - a code review
 * (2026-09-06) caught the first version of this file importing
 * NotificationType for the manifest side too, which type-checked as
 * `any` at the real call site (`lib/plugins.ts`'s manifest is generated
 * from JSON Schema, `default_channels`) and would have thrown inside
 * `trigger()` the moment any package populated this for real -
 * `type.defaultChannels` reading `undefined` off an object that only
 * ever had `default_channels`. */
interface ManifestNotificationType {
  id: string;
  link?: string | null;
  level: NotificationLevel;
  audience: NotificationAudience;
  template: string;
  configurable: boolean;
  privacy?: boolean;
  /** The spec's channel list, including `robot`. */
  default_channels: readonly string[];
  /** The manifest's declared toast behavior. */
  toast?: boolean;
}

/** Registers every entry in a package's manifest `notifications[]` id-first
 * so re-loading the same package (a smoke re-run, a hot install) never
 * duplicates or drops one. Silently skips an id already claimed by a core
 * type or a different package - two packages (or a package and core)
 * colliding on the same id is a manifest bug the id's own namespacing
 * (`spec/schemas/manifest.schema.json`'s "e.g. weather.severe_alert")
 * exists to prevent, not something a package's own load path should ever
 * paper over by silently overwriting the other's registration. */
export function registerPackageNotificationTypes(manifest: {
  id: string;
  notifications?: readonly ManifestNotificationType[];
}): void {
  for (const declared of manifest.notifications ?? []) {
    if (NOTIFICATION_TYPES.some((t) => t.id === declared.id)) continue;
    if (packageNotificationTypes.has(declared.id)) continue;
    const { default_channels, toast, privacy, ...rest } = declared;
    packageNotificationTypes.set(declared.id, { ...rest, link: declared.link ?? null, privacy: privacy ?? true, defaultChannels: default_channels.filter(isDeliveredChannel), toast: toast ?? true });
  }
}

/** Tests that declare their own version of a package's type drop whatever an earlier file registered (the first one wins); call the result to put it back. */
export function __unregisterPackageNotificationTypeForTests(id: string): () => void {
  const previous = packageNotificationTypes.get(id);
  packageNotificationTypes.delete(id);
  return () => { if (previous) packageNotificationTypes.set(id, previous); else packageNotificationTypes.delete(id); };
}

export function getNotificationType(id: string): NotificationType | undefined {
  return NOTIFICATION_TYPES.find((t) => t.id === id) ?? packageNotificationTypes.get(id);
}
