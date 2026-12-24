# CODE-08 step 7: the Code link redirect and the moved page (2026-12-24)

Type: design record, never published. Status: approved with conditions C20 to C27 (`CODE-08-step7.verdict`). Design before code, dev hub only first; `coding.read_from_parts` stays OFF in every live setting. For a person, the redirect changes nothing to learn: an old Code link opens the same session as a chat, with one notice the first time.

Sources: verdicts `CODE-08` (C1 to C10), `CODE-08-step6` (C11 to C19), `CODE-08-step7` (C20 to C27); `docs/design/RULES.md` rules 1 (fourth amendment), 9 and 12.

## What is already live

The redirect is not new. Commit d7a44f0da (2026-12-23) shipped it ON by default behind `coding.legacy_redirect`; the live hub (installed sha-70f84b1, 2026-12-24) contains it. `CodeRoute` sends `/apps/code` to `/chat?kind=workspace` and `/apps/code/<session>` to `/chat?conversation=<id>` through `GET /api/code/sessions/{id}/conversation`. Notification links to `/apps/code` pass through it. This step proves it against C14 and adds the moved page.

## Live finding, fixed first (C20)

A person demoted from adult to teen or child, whose session already has a workspace chat, gets 200 and the conversation id from the lookup. Only the owner's own id, no transcript, but the chat then refuses them, so the redirect confirms the session exists. Cause: `workspaceConversationForSession` checks ownership, not the adult band, before it looks up the chat. Fix in its own brief, landed before anything else here: the same admission as the chat route runs first and the answer is the same 404 body. Tests, red first and red again with the fix reverted, use a pre-made workspace chat for an owner demoted to teen and to child, plus an admin on a child's session, a shared conversation and a trashed session, for each setting value.

## 1. What changes for a person

- Redirect (today): an old address, bookmark or notification lands on `/chat?conversation=<id>` with the Changes, Terminal and Notes tabs. Code is gone from the rail, phone bar and All apps. The page title and header show the session's title as the chat's title (pin, archive and rename are mirrored).
- One toast on the first redirect in a tab: "Code now lives in chat. Your sessions are in the Code filter." Never twice per tab, and never on the moved page (C25).
- Back and forward: the redirect replaces the old entry, so Back never loops. Tab links (`?tab=terminal`, `/notes`) open that tab.
- An unknown session, another person's, or any person who may not use Code (a teen, a child, a demoted owner) lands on the Code filter, which is empty for them. It never says the session exists.
- Visible only in the moved-page stage: the old address stops redirecting and shows one plain page (section 2). It is worse for a deep link than the redirect; C8 still wants it as a fixed end state before step 9 deletes the Code screens.

## 2. Mechanism

- One key, three values (C21, principle 1): `coding.legacy_redirect` becomes `redirect`, `moved_page` or `off`. Default `redirect`. A stored `true` reads as `redirect` and `false` as `off`, so existing values and the frontend default keep working. No second boolean, so no state where the moved page is on and the redirect is off. Registered with `bun run i18n:settings` and `scripts/settings-ahead-of-spec.json`; household scope; an owner or admin changes it. `off` keeps the old Code screens exactly.
- `moved_page` renders, for `/apps/code/*`, one page: "Code sessions now open as chats. Open your chats and choose the Code filter." One link, "Open your coding chats", to `/chat?kind=workspace`. Kit Elements as shipped (rule 9). It shows no title, path, id, status or transcript text, creates or attaches no workspace, and never calls the conversation lookup (C23); a test asserts the request is not made.
- Deep links (C24): a notification link and a bookmark opened cold (new tab, signed out then in) reach the redirect or the moved page; `/apps/code?conversation=` stays a Code screen; tab links work on `redirect` and fall to the one moved page.
- Server gate unchanged in shape: owner, adult band, workspace chat, not shared; the same 404 body for every other case (C7, C14).

## 3. The clock for "one full release" (C22)

No version tag contains d7a44f0da (latest tag v0.2.182, 2026-12-03). The clock starts at the first live ship whose commit contains it: record that ship's sha, date and the hub's installed tag in `data-scratch/runs/`. It ends after one further ship with the redirect unchanged, the count of old-address opens recorded (counts only, no titles or ids), and fallback, failed and divergence counters at zero. Shipping and moving the key to `moved_page` stay with the owner (C17): record who, when and the counters.

## 4. What stays, what is not done, rollback

- Unchanged (C15, C16, C27): `coding_messages` stays the write and approval store; readers 8, 9 and 10 stay; no deletion, no parts-first write, no new data or route.
- Rollback: set the key back to `redirect` or `off`. No data changes.

## 5. Proof before `moved_page` is set anywhere

1. Tests red first: the C20 cases, the moved page with no lookup, deep links, tab links, the Code filter for a teen, Back and forward through the redirect and the moved page (C25).
2. Dev-hub walkthrough (`scripts/dev.sh start --own`), opened by the session, screenshots at 1211 px and 375 px (C26): redirect landing, moved page, unknown-session landing, a teen opening the old address. Saved under `data-scratch/reports/shell-redesign/`.
3. Real-run numbers on a dev database copy: compare EQUAL, `coding_messages` checksum unchanged.
4. Full `check.sh` under the lock, or a named override with a medium code review, plus an independent read-only review (C18, C27).

## 6. CODE-09 dependency

CODE-09 needs this step and one clean release (C19). First cut:

- The Code filter of the chat list becomes the list screen: conversations with a workspace, the same sessions and rows.
- Rows show existing session fields (title, status, needs-you, unread, pin, archive); no new data, table or route.
- Code stays in the sidebar until the list matches the old list row for row on a dev copy.
- Proof: screenshots at 1211 px and 375 px, row-count equality with the old list, owner-only check for a teen and an admin.
