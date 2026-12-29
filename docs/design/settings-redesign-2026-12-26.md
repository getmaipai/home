# Settings redesign: ten pages, no tabs, one home per topic (2026-12-26)

Status: approved by Jesse on 2026-12-26 ("Build it", the whole design, including dropping the Stack menu copy). Built and on `main` (2026-12-29), not yet shipped. Open: the four-role screen review (SETTINGS-RD-06) and phone pairing under Add a device, which has no screen yet.

A settings audit on 2026-12-26 captured all 39 settings screens (1440 and 402 wide, demo data, signed in as owner). It found 20
left-column entries, 2 to 6 tabs per page, 394 registry settings (225 household, 135 personal, 34 device), lists and repair
actions inside Settings, topics with several homes, and camera and learning switches folded under a Home Assistant card.

## 1. Rules for every settings page

1. **A setting is a choice.** Lists of things, live readings and repair actions live on a manage screen or in the Stack admin, linked from the page.
2. **One home per topic.** Other places link to it.
3. **No tabs.** A page, then a detail page or a dialog. Same on a phone and a desktop.
4. **At most 10 visible rows per page.** A row shows its current value and opens a dialog or a detail page. Advanced settings are a detail page, never an in-place fold.

A "row" is one setting, one link to a detail page, or one action. A detail page follows the same cap. A list on a manage screen
(devices, voices, people) is not a settings page and has no cap.

## 2. The menu

One Settings entry, one column (RULES S1). A child or teen sees only the pages with something that applies to them (existing
`bands`, `min_role` and `needs`; no gate changes).

| Group | Page | Holds |
|---|---|---|
| You | Account | sign-in, devices, linked accounts |
| You | Look and ease | theme, text, comfort |
| You | Assistant | personality, voice, chat |
| You | Notifications | what, where, quiet hours |
| You | Privacy and memory | memory, face, voice print, your data |
| Home (admin) | People and safety | users, child and teen limits, what Home may notice |
| Home (admin) | AI and media | models (detail page "AI and models", the name RULES W1 uses), voices, voice commands, styles, search, offline books, pictures, video, music |
| Home (admin) | Devices | robots, computers |
| Home (admin) | Connections | one row per service |
| Home (admin) | System | updates, backups, storage, network |

## 3. Where today's screens go

| Today (section, tab) | New home |
|---|---|
| Profile | Account; face and voice print enrollment to Privacy and memory |
| Chat: Coding keys; Connected accounts; agent Accounts and Usage | Account (detail pages) |
| Chat: General, Personalization | Assistant |
| Chat: Skills | Apps (a manage screen), one link row on Assistant |
| Chat: Keyboard shortcuts | Help, one link row on Look and ease |
| Voice and robot (Voice, This device, Robot, Listening and playback) | Assistant |
| Notifications | Notifications |
| Your data (Data and privacy) | Privacy and memory |
| Your data: Developer tools | gone as a page (it is empty); its two expert keys go to Privacy and memory > Advanced, admin only |
| Household (Users, The home) | People and safety > People; The home to System |
| Privacy and safety (Children and teens, Blocked sites) | People and safety (blocked sites as a detail page) |
| Stack General, Models; Styles; Media; Voices; Search and web | AI and media (detail pages) |
| Stack Engines, Monitor, Maintain | Status page and Stack admin, one link row on System |
| Apps and devices: Devices; Computers; Who is connected | Devices |
| Apps and devices: Connections | Connections, one detail page per service |
| Camera and learning switches under Home Assistant | People and safety > What Home may notice |
| Backups and updates; Advanced (Network, Checks, Developer) | System (detail pages) |
| Finish setting up checklist | Home page |
| Undo history | Activity, the person's own rows only (rule 6a), from the data already loaded; no new polling (S6) |
| Voices tab: Commands | AI and media > Voice commands (manage screen) |
| Telegram link and toggles (personal) | Notifications |
| Telegram bot and home quiet hours | Connections > Telegram |
| Phone pairing, robot pairing and password | Devices (Add a device dialog and device detail) |

Old `/settings/...` paths redirect to the new page or detail page; a redirect table test covers every path that exists today.

**Dropping the Stack mirror.** STACK-MENU-SYNC-01 (2026-11-27) copied the Stack admin menu into Settings tab for tab. This
reverses it: choosing models, levels, styles and coding access stays in Home under AI and media; running the engine computer
(engines, monitor, maintain) is the Stack admin's job. Home keeps one "Open Stack admin" link row on System. No Stack API
changes; no Stack record or key is removed by this.

The mounts built on that mirror move as follows (STACK-RELAY-01 and NEEDS-ATTENTION-HOME-01, both in
[stack-menu-in-home-2026-11-27.md](../plans/stack-menu-in-home-2026-11-27.md)). The `/api/stack/relay/*` and `/api/stack/health`
routes and their gates stay. Models, downloads, styles, modes and licenses stay in Home under AI and media. Hosted browser stays
its own app. Drives and storage go to System > Storage. Connections and the Stack's notifications screen go to Connections. Health
items stay on the Status page, which System links to. Overview, activity, resources, hardware, engines, updates, stack version,
computer updates, Stack settings, tools, account and helper are Stack admin only, behind the one link row.

**What stays the same on a detail page.** Each detail page keeps the `min_role`, `bands` and `needs` of the cards it takes, and
`advanced` keys get their own registry groups so every group is still in exactly one card (S4). Adult-only styles stay redacted as
today (no name, size or preview), a Stack that does not answer still shows the one "not answering" card instead of its page
(fail closed), and the existing refusal and band tests move with the screens (rule 0).

## 4. The connections and notice pages

Connections shows one row per service with its state: Home Assistant, Cameras (Frigate), Mail and calendar, Plex and
Overseerr, Telegram, then any other declared integration. Each opens a detail page with that service's addresses, keys and
options. People and safety > What Home may notice holds Care notices, Learn names, Learn from the robot and Urgent events,
with the camera switches they depend on. The registry groups are split so that each group is still placed in exactly one card
(RULES S4); no key changes its default, scope or gate.

## 5. The check

A test in `commons` spec (`areas-check`) and Home fails when: a setting has no page; a page or detail page shows more than 10
rows; two rows on a page have the same label; or a label, help line or option contains a raw key or event name. Breaks that
exist on the day the check lands are listed in one allowlist file that may only shrink (the test fails if an entry is no
longer needed or a new one is added).

## 6. Layout parts

Rule 9 and S4: the shell is still the one `SettingsShell` from `commons`; Home writes no layout. `commons` gains, additively:
a value row (current value, chevron, opens a dialog; a drawer on a phone) and section detail pages declared as data in
`areas.json` (each with its own cards or view), drawn by the shell with a trail and Back. Section `tabs` stay in the schema
for package settings areas until no area uses them.

### Reuse check (org principle 6)

| Need | Existing part | What is added |
|---|---|---|
| Trail and Back on a detail page | `SettingsShell` already has `trail` and `onBack` (kit `Breadcrumb`) | detail pages declared in `areas.json` instead of Home passing them by hand |
| A row with its value that opens a dialog | `SettingRow` already sums up its value and opens a kit `Dialog` for choices of more than four | the same for text, secrets and unit values; an additive prop, no new component |
| A row that opens a detail page | `SettingsLinks` / the kit `Item` with a chevron, as shipped | nothing new beyond the data |
| Device list and detail | `HouseholdRobotsSection` detail screen (SETTINGS-UX-04) | its hand-written tabs become detail rows |

No new Element, wrapper or `className` on a kit part. If a look is missing, it is a `commons` prop first (rule 9).

## 7. Build order (backlog SETTINGS-RD-01 to -06)

1. RD-01: broken text and states (raw "Send remind.due/alarm.due/timer.done to Bark" labels; stale "Settings, Account,
   Connected accounts" and "Settings, Models and storage"; stray "do"/"ask" lines; "Not supported in this hub version yet"
   rows; storage caps in bytes; empty Developer tools page; "Model per job" rows saying "Options are not available here";
   duplicate "Wake word", "Adult-only styles", "Level when nobody says"; British "behaviour" and "Licences").
2. RD-02: move the advanced settings out of the Home Assistant card and split Connections per service.
3. RD-03: the check and its shrink-only list.
4. RD-04: value rows and detail pages in `commons`, tagged, pinned in Home.
5. RD-05: the 10-entry menu, page moves and redirects.
6. RD-06: every screen opened at 1440 and 402 as owner, adult, teen and child; user doc page and generated settings reference.

## Supersedes

- [settings-ia-2026-10-18.md](settings-ia-2026-10-18.md): its 9 household and 7 personal pages, slice order and unbuilt
  items SETTINGS-IA-02 to -09. Kit badges, Changed filter and New markers (IA-03, IA-07, IA-08) are dropped until asked for.
- [settings-layout-revamp-2026-10-22.md](settings-layout-revamp-2026-10-22.md): page tabs (3.2, 3.3, 3.4, the architect
  ruling's data tabs, SETTINGS-UX-03b and SETTINGS-UX-06). Its column, value rows, detail screens and dialogs stand.
- [stack-menu-in-home-2026-11-27.md](../plans/stack-menu-in-home-2026-11-27.md): the mirrored Stack menu.
