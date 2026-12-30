---
title: "One Parents screen holds every per-person limit"
type: reference
audience: developer
status: proposed
date: 2026-12-29
---

Parents' controls are spread over four screens. This design puts each limit on one Parents screen under People and safety, shows only what a person's role can use, and changes no gate, default or protection. Building it is a later item.

## What is wrong today

A parent sets limits on the person access page, on two profile tabs that appear only for a child, on the Users list (blocked sites) and on several home-wide pages. A teen has no per-person limits or topics screen. Several limits have no screen at all.

## The Parents screen

Settings > People and safety > Parents. Only an admin sees it, as today. It has no tabs, at most 10 rows on a page, and every row shows its current value and whether it comes from the role or was changed.

The first page lists the people in the home with their role, then one row, Home-wide limits.

### One person's page

| Row | Holds |
|---|---|
| Role | Role; for a guest, the guest controls and end date |
| Content | Content level (with each kind), unrated items, content filters, safe search, page cleaning |
| Topics | The sensitive-subject answers and family stories |
| What they can use | Features, Boost and Max, longer thinking, notes, reply alerts, photo uploads, pictures in answers, companions, synths, teen morning brief |
| Time | Quiet time, study mode, quiet hours, daily minutes, approved media |
| Making things | The cartoon picture and video switch for this person |
| Blocked sites | This person's own block and allow choices |
| Robot | How robots address, greet, follow up with and watch this person |
| Coding | Terminal, API keys, session, token and time limits |
| Sign-in and storage | Required PIN lock, lock delay, storage limit |

A row is absent when the person's role can never use what it limits, using the rules the gates apply today. A control whose key is for a child only stays for a child only; widening it to teens is a gate change and is not part of this design.

### Home-wide limits

| Row | Holds |
|---|---|
| Children and teens | Web search switches, DuckDuckGo for minors, teen podcasts, cartoon pictures on or off and daily limits, children and teens making shows |
| Blocked sites | Block and allow lists for the home and for each role |
| Topics for teens | The two teen topic levels |
| News by role | News lists and extra feeds per role |
| Quiet hours | Home quiet hours |

Switches that turn a feature off for the whole home (pause chat, pictures, video, music, styles, companions, robot live view, coding) stay on their feature page. Each already has one home there; Parents does not repeat them.

Also unchanged and not on this screen: who can control which rooms (Home Assistant page), another computer's access level (Computers), coding sharing quotas, the chat and News sentence rules, the bedtime-audio exemption, and the automatic lockout after wrong PIN tries. `people.enabled`, `people.local_only` and the extra-media-minutes endpoint have no screen found, and get none here.

## Built from what exists

This designs the open backlog item PARENT-CONTROLS-UI-01. It adds no new layout and no wrapper.

| Need | Existing part | What the build adds |
|---|---|---|
| The page and its rows | Kit `SettingsShell`, value rows and detail pages | Pages declared as data in `areas.json` (RULES S4), in `commons` first |
| Limits and topics per person | The kit settings shell already drawn on the profile tabs | The same cards under the person's page |
| Blocked sites per person | `SiteBlocksSection` | Moved, not rewritten |
| Features a person can use | `PersonAccessEditor` and `FeatureAccess` | Moved, not rewritten |

A look that no existing part reaches is a `commons` prop first (RULES rule 9).

## Merged and removed

- The child-only Limits and Topics tabs on a profile become rows of the person's page. The profile links to it.
- Blocked sites by person moves from the Users list to the person's page.
- The person access page is replaced by the person's page.
- Companions keeps one parent row; the Add user checkbox stays as part of creating a person.
- Coding terminal and session lock each keep one parent control. A person's own page shows their lock as it does today.
- The retired adult-style switches are removed from the registry.
- A person's own content level and own filters stay on their own page. They are not parent controls.
- Asks waiting for a decision stay in Activity.

## Gaps to settle before the build

These were read from code and not reproduced. None is changed here.

1. Settled: `media.allowlist_only` is enforced (`backend/src/lib/media/access.ts:23`, tested in `backend/tests/limitsEnforced.test.ts`). `appHost.ts:136` adds a stricter role rule on top.
2. Settled: eight of the nine daily-minutes limits have no reader, so they are hidden until metered (ALLOWANCE-METER-01). Keys and stored values stay.
3. No reader in Home for `coding.person.network_hosts`, `git_hosts` and `sandbox_size`. The Stack may enforce them.
4. Safe search, page cleaning, photo uploads, pictures in answers and the robot switches have no screen a parent can use for a child.
5. Limits and Topics show for a child only (`frontend/src/shell/pages/PersonProfilePage.tsx:42`).
6. Any adult, not only an owner or admin, can decide an ask (`backend/src/routes/approvals.ts:61`). This may be intended.

The build must not show a control that does nothing: gap 3 is fixed or the control is left out.

## Inventory

Every control that limits a person on 2026-12-29, read from code. "No reader found" and "unverified" are search results, not proof.

| Control | Declared in | Page today | Roles | What it does | Overlaps |
|---|---|---|---|---|---|
| content.ceiling | backend/src/settings/accessKeys.ts:12 | Person access page (People > name) | all; role default child G, teen PG-13, adult X; admin sets | Highest rating the person sees anywhere | content.own_ceiling; content.filters |
| content.ceiling.{chat,web,news,library,made} | backend/src/settings/accessKeys.ts:61 | Person access page (People > name) | all; default follows content.ceiling | Rating ceiling per content kind | content.ceiling |
| content.unrated | backend/src/settings/accessKeys.ts:63 | Person access page (People > name) | child no, teen no, adult yes | Whether unrated items show | content.own_unrated |
| content.unrated.{kind} | backend/src/settings/accessKeys.ts:67 | Person access page (People > name) | all; default follows content.unrated | Unrated items per content kind | content.unrated |
| content.own_ceiling[.kind] | backend/src/settings/accessKeys.ts:68 | Own profile page > Content tab | everyone, own page only | Person lowers own ceiling | content.ceiling |
| content.own_unrated | backend/src/settings/accessKeys.ts:70 | Own profile page > Content tab | everyone, own page only | Person hides unrated items | content.unrated |
| content.filters | backend/src/settings/contentKeys.ts:4 | Person access page (People > name); own Content tab | admin any; adult own; child/teen cannot set own | Extra content categories held back | content.ceiling; search.blocklists; topics.* |
| content.policy.chat | backend/src/settings/contentKeys.ts:24 | no screen (lives_in household.ai_advanced_chat has no card; unverified) | household; all below X | Sentence wording rules on chat replies | content.ceiling |
| content.policy.news | backend/src/settings/contentKeys.ts:25 | no screen (same; unverified) | household; all below X | Sentence wording rules on News | content.ceiling |
| access.thinking | backend/src/settings/accessKeys.ts:16 | Profile page > Limits tab (child only); no screen for teen/adult | child off, teen off, adult on | May use longer thinking | - |
| access.tier.boost | backend/src/settings/accessKeys.ts:17 | Profile page > Limits tab (child only); no screen for teen/adult (AI models page is per level, not per key) | child none, teen all, adult all | Which work may use Boost | grant tier.*; engines.*.tier.boost |
| access.tier.max | backend/src/settings/accessKeys.ts:18 | Profile page > Limits tab (child only); no screen for teen/adult | all default none; owner/admin always; teen pictures only | Which work may use Max | grant tier.max, tier.max:<category> |
| access.notes | backend/src/settings/accessKeys.ts:47 | Profile page > Limits tab (child only); no screen for teen/adult | child off, teen off, adult on; UI also requires adult | May use notes | - |
| access.reply_alerts | backend/src/settings/accessKeys.ts:46 | Profile page > Limits tab (child only); no screen for teen/adult | child off, teen off, adult on | May get mail reply alerts | mail.reply_alerts |
| allowance.media.daily_minutes | spec `keys.json`:87 | Profile page > Limits tab (child only); budget page Advanced > Media minutes | all; refuses child/teen only; adult advisory; guardian-set for minors | Daily media watch minutes (0 = none) | media.budget extend API |
| allowance.{family,fun,health,home,info,learning,robot_body,utilities}.daily_minutes | spec `keys.json`:3 | no screen: hidden until metered | any | Daily minutes per package category; no reader | allowance.media.daily_minutes |
| POST /api/media/budget/{personId}/extend (media_watch_days.extendedMin) | backend/src/routes/media.ts:392 | no screen (no frontend caller found) | owner/admin | Adds media minutes for today | allowance.media.daily_minutes |
| media.budget.exempt_bedtime_audio | backend/src/settings/mediaKeys.ts:4 | Settings > Advanced > Media minutes | household | Audio does not count against media minutes | - |
| media.allowlist_only | backend/src/settings/mediaKeys.ts:3 | Profile page > Limits tab (child only) | child true, teen/adult false; enforced on media reads | Approved media only | allowlistOnly() role rule |
| media_sources.visible_to / allowlistOnly() | backend/src/lib/media/appHost.ts:136 | no screen found (unverified) | child and guest | Child sees library plus followed channels only | media.allowlist_only |
| person.chat_quiet.enabled | backend/src/settings/childRestKeys.ts:7 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Closes chat during hours | person.quiet_hours.* (notifications); chat.paused |
| person.chat_quiet.from | backend/src/settings/childRestKeys.ts:8 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Quiet time start | person.quiet_hours.* (notifications); chat.paused |
| person.chat_quiet.to | backend/src/settings/childRestKeys.ts:9 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Quiet time end | person.quiet_hours.* (notifications); chat.paused |
| person.chat_quiet.days | backend/src/settings/childRestKeys.ts:10 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Quiet time days | person.quiet_hours.* (notifications); chat.paused |
| person.study_mode.enabled | backend/src/settings/childRestKeys.ts:11 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Only learning tools on | person.quiet_hours.* (notifications); chat.paused |
| person.study_mode.from | backend/src/settings/childRestKeys.ts:12 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Study start | person.quiet_hours.* (notifications); chat.paused |
| person.study_mode.to | backend/src/settings/childRestKeys.ts:13 | Person access page (People > name) > Quiet time and study | child, teen (and guest with minor controls); admin sets; hidden from them | Study end | person.quiet_hours.* (notifications); chat.paused |
| person.quiet_hours.from / .to | backend/src/settings/adultQuietKeys.ts:14 | Settings > Notifications (own); no guardian screen found (unverified) | minor: guardian sets; adult own | Hold notifications/companion starts in window | household.quiet_hours.*; person.chat_quiet.* |
| person.quiet_hours.enabled / .days | backend/src/settings/adultQuietKeys.ts:8 | Settings > Notifications (own) | adult only | Adult turns own quiet hours on/off and days | person.quiet_hours.from |
| household.quiet_hours.from / .to | spec `keys.json`:1780 | Settings household notifications | all | Household quiet window | person.quiet_hours.* |
| chat.paused | backend/src/settings/aiKeys.ts:81 | Stack > Chat pause | household, everyone | Turns chat off for everyone | person.chat_quiet.*; grant/use |
| chat.paused_message | backend/src/settings/aiKeys.ts:107 | Stack > Chat pause | household | Line shown while chat paused | - |
| grants table (use:<package>) allow/deny | backend/src/db/schema.ts:2268 | Person access page (People > name) > What <name> can use | all except self; minors cannot Allow above package min_role; deny always | Per-person feature access | manifest min_role |
| package manifest min_role | backend/packages/*/manifest.json | Shown as "Allowed by role" on person access page | teen: lock-doors, format-email, place/book-lookup, feeds; adult: mail, calendar, money, paperless, video/music makers etc | Role floor per package | grants use:<id> |
| grant use:code (Coding) | frontend/src/apps/settings/FeatureAccess.tsx:62 | Person access page (People > name); Settings > Coding > Who can use Coding | adult by default; child/teen explicit allow (confirm); guest never | Who may use Coding | coding.adults_by_default; coding.person.api_keys |
| grant tier.max / tier.max:<category> | backend/src/lib/filter/pass.ts:122 | AI models > Who can use each level (unverified that it writes grants) | child never; teen pictures only; adult yes | Assign Max tier | access.tier.max |
| grants house.see / house.control / house.confirm | frontend/src/shell/pages/settings/HouseSettings.tsx:31 | Settings > Apps and devices > Home Assistant | per person; owner always | Which rooms/devices a person sees or controls | package lock-doors min_role |
| companions.allowed | spec `keys.json`:5070 | Chat > AI companions (own); Users list household switch; Add user checkbox; person page > More area | everyone; guardian sets for all roles | AI companions on or off | synths.* |
| synths.real_people | spec `keys.json`:7395 | synths card (Media > Synths / Chat > Synth controls) | child/teen ask, adult all; guardian for minors | Synths based on real people | synths.real_people_allowed |
| synths.real_people_allowed | spec `keys.json`:7437 | synths card (unverified drawn) | minors; guardian | Real-person synths a parent allowed | synths.real_people |
| synths.of_me | spec `keys.json`:7376 | synths card | everyone, own | May others base a synth on me | - |
| talent.minors.make | spec `keys.json`:7357 | synths card | household; child, teen | Minors may make shows | - |
| generation.kids | backend/src/settings/pictureKeys.ts:64 | Media > Children and teens | children (and guest child controls) | Children may make cartoon pictures/videos | generation.kid_enabled |
| generation.kid_enabled | backend/src/settings/pictureKeys.ts:125 | Profile page > page (child only) (kid pictures block) | child; guardian; teen key has no effect (unverified) | Per-child cartoon switch | generation.kids; grants use: |
| generation.kids_daily_pictures (+ kid_usage table) | backend/src/settings/pictureKeys.ts:76 | Media > Children and teens | child | Daily cartoon picture limit | - |
| generation.kids_daily_videos | backend/src/settings/pictureKeys.ts:88 | Media > Children and teens | child | Daily cartoon video limit | - |
| generation.adults | backend/src/settings/pictureKeys.ts:9 | Media > Pictures | adults; teens unaffected | Adults may make pictures | generation.kids |
| generation.video.enabled | backend/src/settings/videoKeys.ts:10 | Media > Videos | everyone | Video making on or off | - |
| generation.music.enabled | backend/src/settings/musicKeys.ts:54 | Media > Music | adults; minors never | Adults may make songs | - |
| generation.styles.adult_only | backend/src/settings/pictureKeys.ts:21 | Stack > Styles | adults; minors never | Allow adult-only styles | generation.adult_adapters (retired group) |
| generation.adult_adapters / generation.video.adult_adapters | spec `keys.json`:1214 | no screen (retired group media_styles_old) | adults | Old adult style switches | generation.styles.adult_only |
| lora_people table | backend/src/db/schema.ts:2680 | Stack > Styles (unverified) | named adults only | Adults who may use one style | generation.styles.adult_only |
| person.storage cap | backend/src/lib/settings.ts:845 | Profile page > Limits tab (child only) > Storage | admin sets; anyone capped | Storage limit per person | household storage |
| search.web.child_mode | spec `keys.json`:3454 | Settings > Web search (teens and children block) | household; child | Web search for children | - |
| search.web.teen_mode | spec `keys.json`:3481 | same | household; teen | Web search for teens | - |
| search.ddgs_for_minors | backend/src/settings/minorDdgsKeys.ts:7 | same (only if ddgs set up) | household; teen/child | DuckDuckGo results for minors | search.web.*_mode |
| podcasts.directory.teens | spec `keys.json`:6127 | Settings > media online card | household; teen | Teens may find podcasts | - |
| search.safe_search | backend/src/settings/searchKeys.ts:60 | Chat > Search (own only; no parent screen for a child) | child strict; teen default moderate, private; adult off; floor = content level | Search strictness | content.ceiling.web |
| search.page_text_cleaning | spec `keys.json`:3316 | Chat > Search (own) | child/teen on, guardian only; adult self | Clean web pages before reading | - |
| search.blocklists | spec `keys.json`:3645 | Privacy and safety > Blocked sites | household default | Kinds of sites blocked everywhere | search.blocklists.<role>; content.filters |
| search.blocklists.{child,teen,adult} | spec `keys.json`:3508 | Blocked sites | household per role | Block lists by role | search.blocklists |
| search.hosts.deny / .allow (+ .child/.teen/.adult) | spec `keys.json`:3700 | Blocked sites | household, per role | Always block / allow named sites | search.blocklists |
| per-person site blocks (person layer of search.blocklists) | frontend/src/apps/settings/UsersSection.tsx:264 | Household > Manage: Blocked sites by person | child and teen only (guest excluded); not self | Per-person block overrides | search.blocklists.<role> |
| news.lists.{child,teen,adult} | spec `keys.json`:1858 | Search and web > News shelf (spec card removed in settingsAreas.ts:33; unverified) | household per role | Which feed lists each role sees | news.feeds.* |
| news.feeds.{child,teen,adult} | spec `keys.json`:1951 | News shelf (same) | household per role | Extra feeds by role | news.lists.* |
| topics.bodies | spec `keys.json`:4758 | Profile page > Topics tab (child only) | child; guardian; no screen for teen/guest-adult | How sensitive subject is answered | topics.teen.* ; content.filters |
| topics.health | spec `keys.json`:4792 | Profile page > Topics tab (child only) | child; guardian; no screen for teen/guest-adult | How sensitive subject is answered | topics.teen.* ; content.filters |
| topics.risk | spec `keys.json`:4826 | Profile page > Topics tab (child only) | child; guardian; no screen for teen/guest-adult | How sensitive subject is answered | topics.teen.* ; content.filters |
| topics.violence | spec `keys.json`:4860 | Profile page > Topics tab (child only) | child; guardian; no screen for teen/guest-adult | How sensitive subject is answered | topics.teen.* ; content.filters |
| topics.family_stories | spec `keys.json`:4894 | Profile page > Topics tab (child only) | child; guardian; no screen for teen/guest-adult | How sensitive subject is answered | topics.teen.* ; content.filters |
| topics.family_story_names | spec `keys.json`:4925 | Profile page > Topics tab (child only) | child; guardian; no screen for teen/guest-adult | How sensitive subject is answered | topics.teen.* ; content.filters |
| topics.teen.bodies / topics.teen.risk | spec `keys.json`:4942 | Privacy and safety > Sensitive subjects with teen controls | teen (household) | Teen subject handling | topics.bodies, topics.risk |
| chat.photo_uploads | backend/src/settings/aiKeys.ts:67 | Chat > Chat (card bands teen, adult) | child off until guardian; teen/adult on | May send photos; no guardian screen for child | - |
| reference.images | backend/src/settings/referenceKeys.ts:30 | Chat > Chat (bands teen, adult) | same | Pictures in answers; no guardian screen for child | - |
| person.robot.may_address | spec `keys.json`:2419 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| person.robot.follow_up | spec `keys.json`:2391 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| person.robot.greet_by_name | spec `keys.json`:2405 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| person.robot.playful_clips | spec `keys.json`:2433 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| person.robot.topics | spec `keys.json`:2447 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| person.vision.watch | spec `keys.json`:2483 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| person.vision.gestures | spec `keys.json`:2469 | Voice and robot > Robot (card bands adult only) | child off/limited until guardian; no guardian screen found | Robot behavior toward person | - |
| music.dj | spec `keys.json`:1592 | Voice and robot > Music (own) | child/teen off, guardian; adult self | DJ voice between songs | - |
| robot.live_view.enabled | spec `keys.json`:2891 | Apps and devices > Robot | household | Allow camera live view | - |
| robot.live_view.who | spec `keys.json`:2905 | Apps and devices > Robot | admins plus named adults; never minors | Who may view camera | - |
| brief.teen.enabled | backend/src/settings/teenBriefKeys.ts:6 | Person access page (People > name) > Morning brief (teens); own Brief page read-only | teen; guardian | Teen morning brief on or off | - |
| coding.person.terminal | backend/src/settings/codingTerminalKeys.ts:4 | Person access page (People > name); Chat > Coding/person.coding card | all off by default; guardian for minors | Terminal access in Coding | - |
| coding.person.api_keys | spec `keys.json`:5844 | no screen (set by Coding allow dialog only) | child/teen limited, guardian; adult mostly unlimited | Make API keys | - |
| coding.person.max_sessions | spec `keys.json`:5943 | no screen | child/teen limited, guardian; adult mostly unlimited | Sessions at once | - |
| coding.person.daily_tokens | spec `keys.json`:5979 | no screen | child/teen limited, guardian; adult mostly unlimited | Daily tokens | - |
| coding.person.message_minutes | spec `keys.json`:6057 | no screen | child/teen limited, guardian; adult mostly unlimited | Minutes per message | - |
| coding.person.network_hosts | spec `keys.json`:5908 | no screen | child/teen limited, guardian; adult mostly unlimited | Network hosts ; NO READER FOUND | - |
| coding.person.git_hosts | spec `keys.json`:5876 | no screen | child/teen limited, guardian; adult mostly unlimited | Git hosts ; NO READER FOUND | - |
| coding.person.sandbox_size | spec `keys.json`:6015 | no screen | child/teen limited, guardian; adult mostly unlimited | Sandbox size ; NO READER FOUND | - |
| coding.person.outside_workers / outside_max_mode / max_external_sessions | unverified | admin route routes/codingOutsideAdmin.ts:50; no screen found (unverified) | per person; admin | Outside coding agents allowed and capped | - |
| coding.adults_by_default | spec `keys.json`:5606 | Stack > Who can code | adults | Adults get Coding without a grant | grant use:code |
| coding.enabled / coding.paused | spec `keys.json`:5521 | Stack > Coding | household | Coding on/off or paused | chat.paused |
| coding.max_streams_per_person / requests_per_minute_per_key / daily_tokens_per_person | spec `keys.json`:5623 | Stack > Sharing the computer | everyone | Coding quotas | coding.person.daily_tokens |
| person_api_tokens.limits.requests_per_minute | backend/src/db/schema.ts:153 | no screen (unverified) | token owner | Rate limit on a token | coding.requests_per_minute_per_key |
| computer_access.ceiling | backend/src/db/schema.ts:255 | Coding computers admin page | per person; admin | Level on another computer (look/folders/machine) | - |
| approvals table (install_package, browse_url, robot_action) | backend/src/db/schema.ts:2294 | Activity > Waiting on you; chat ApprovalCard | asker any; decider owner/admin/adult, not self | Ask flow needing approval | - |
| people.role | backend/src/db/schema.ts:24 | Person access page > Role; Add user | owner changes; all | Role that sets defaults | - |
| people.controls | backend/src/db/schema.ts:45 | Person access page > Controls | guest only | Guest gets child/teen/adult defaults | people.role |
| people.guest_expires_at | backend/src/db/schema.ts:42 | shown in Users list; no editor found | guest | Guest account disables on expiry | - |
| people.enabled | backend/src/db/schema.ts:39 | no screen found (unverified) | any | Account disabled | - |
| people.local_only | backend/src/db/schema.ts:27 | no screen found (unverified) | any | Person restricted to home network (enforcement unverified) | - |
| security.session_lock_required / people.sessionLockRequired | backend/src/settings/securityKeys.ts:15 | Person access page (People > name) > More; Your data > Session lock | admin only to set | Force PIN lock | each other |
| security.session_lock_timeout_minutes | backend/src/settings/securityKeys.ts:26 | Person access page (People > name) > More; Session lock | admin only | Lock after idle minutes | - |
| person_credentials.locked_until / adult_locked_until | backend/src/db/schema.ts:90 | no screen (automatic) | any / adult | Lockout after wrong PIN tries | - |

## Architect verdict

APPROVED (PREP-04, 2026-12-29): fits RULES S4, rule 9, C3 and org principle 6. A first pass was rejected for a missing reuse check and an incomplete Supersedes; both are fixed.

## Supersedes

- [settings-redesign-2026-12-26.md](settings-redesign-2026-12-26.md), only the People and safety row "child and teen limits" in its menu table: those limits move under Parents. Everything else in that record stands.
- [people-roles-and-account-2026-10-17.md](people-roles-and-account-2026-10-17.md), its "Parental controls" paragraph (PARENT-CONTROLS-UI-01): the Family page with Limits, Topics and Sites tabs becomes this screen. "Nothing for teens at person level" stays true for keys that are child only; rows a teen's role can use (features, content, time, blocked sites) appear for a teen.
