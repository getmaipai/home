# Hub folder picker for Code sessions: safety design (2026-12-16)

Let a person start a Code session from a folder on the hub, but never let the agent touch that folder. The picker browses only admin-defined roots, Home copies the chosen folder into the session's sandbox workspace, and the original stays unchanged. No host mount, ever, in this version.

Page type: design plan (a working record, never published as a docs page). Audience: developer. Status: proposed, for the architect's verdict (item `CODE-HUB-FOLDER-2026-12-16`). Nothing here is built. Read from this worktree at `202b508d1`; nothing fetched.

## 1. What the person wants

In the New session page (`frontend/src/apps/code/NewSession.tsx`), the person wants to say "work on my thermostat project" and pick that folder, instead of starting empty or reusing another session's repository ("New session here", W1-C, N2). In plain words:

- A chip under the composer reads "Folder". It opens a list of the places the household shared for coding, plus "My projects".
- The person opens folders (folders only, no file names) and chooses one. The chip shows "Family projects / thermostat".
- On the first message Home copies the folder into the session, says "Copied 312 files (4.1 MB). The original is not changed", and the session works on the copy.
- The Changes tab shows what the agent changed against the copy. To get the work back, the person downloads a patch or, in a later phase, clicks "Apply to folder" after reading the diff.
- "Runs in" (parity C4, Skydive SC5) names the folder by its label and relative path, never the host path.

What exists today (checked in this worktree): `repo.kind: "hub_folder"` is in the spec shape and `codeApi.ts`, and `codeTranscript.ts` prints it, but no backend code reads `repo.path`. `createCodingSession` accepts any `path` string unchecked. Nothing seeds a workspace from a repository either: `cloneIntoWorkspace` (`lib/gitHost.ts`) has no caller, and `codingSandbox.ts` only `mkdir`s `<coding root>/<person>/<session>/work`. The Stack mounts a workspace only inside its own coding root (`STACK_CODING_ROOT`), so a host folder outside it cannot be mounted today. `docs/design/local-coding-2026-10-17.md` section 3.4 once planned a read-only "Add a folder from Home" mount (`mounts`, household storage file ids); it is unbuilt. `lib/folderBrowse.ts` (the setup wizard's picker) lists the whole machine from the home folder, refusing only system roots and the program folder, and is not safe for this (section 2).

## 2. Threat model

The hub process can read everything the hub's account can: the database, the keystore, mail credentials, every person's files. A picker turns "which folder" into a question a person, a minor, or text the agent read can steer. Strongest attack per surface:

| Surface | What is at risk | Strongest attack | Control (rules in section 4) |
|---|---|---|---|
| Secrets in the chosen folder | `.env`, SSH and cloud keys, `.git/config` with a token in a remote URL | An honest project folder holds a key; the agent reads it and, with hosts allowed, sends it out | Copy excludes secret names and `.git`; gitleaks over the copy blocks the import with path and line |
| Home's database and keystore | `hub.db`, `keys/`, tokens, mail credentials under the data directory | Pick the data directory or its parent (`/usr/local/maipai-home`, or any folder the admin chose for records or models during setup); the copy hands the agent the keystore | Deny list by realpath; a root is refused if it contains or sits inside any denied path |
| Other people's data on a shared hub | Other persons' workspaces, household files, NAS mounts, another person's projects folder | Willow's session imports `<coding root>/<other person>/...` or a NAS mount | Roots are admin-defined and per person; the coding root and NAS mounts are denied; a person's own projects folder is the only automatic root |
| System folders | `/System`, `/etc`, `/Users`, `/Volumes`, `~/Library`, `~/.ssh` | Browse upward with `..` or an absolute path to `/` | No absolute paths accepted; only root id plus relative path; `..` refused; system roots and dotfolders denied |
| Symlinks and traversal | Any file the hub can read | A link inside an allowed root points at `~/.ssh/id_rsa`; a folder is swapped for a link between the check and the copy; a hard link or mount point crosses a boundary | Links are never followed or copied; per-component `lstat`, `O_NOFOLLOW`, identity re-check after open; same device only; files with a link count above 1 skipped |
| A minor choosing a folder | Household data reaching a child, a child's code reaching the adult world | A granted teen picks a household root; or imports a folder that holds adult content | Floor 6 holds by default: a minor sees only their own projects folder; widening is a per-person admin override (C3), never the minor's choice |
| The agent running on a mounted host folder | The real files, with no checkpoint | Prompt injection in a README tells the agent to delete or rewrite the mounted folder, or to plant a git hook or a `.env` loader that runs on the host | No mount. The agent works on a copy inside the sandbox; the only door to the original is a person's click, and that is a later phase |
| The import itself as a weapon | Disk, time, other sessions | A root holding 200 GB or a million files fills the disk or stalls the hub | Hard limits on files, bytes, depth and time; storage cap per person |

Not a threat here because it is already closed: the agent's network (policy `none`, host-only, no resolver), git credentials (never in the sandbox), and push and pull request (person's click behind the tool brake, `lib/toolBrake.ts`).

## 3. Options on merit

| Option | What it is | Safety | Fit for the person | Verdict |
|---|---|---|---|---|
| A. Allowed roots only | An admin lists folders; the picker browses nothing outside them | Strong, but the agent still needs a way to get files | Good: familiar folders | Adopt as the source list, not as the transport |
| B. Known git repositories | Pick from repositories Home already knows (Gitea or imported); no host browsing | Strongest: no host path ever | Only repos already on a git host; no scratch folder, no unpushed work | Adopt as the existing path (git connections), unchanged, and as a later "Choose a repository" list; not a replacement |
| C. Copy into the sandbox workspace | Home copies the chosen folder into `<coding root>/<person>/<session>/work` | Strong: the agent sees a copy, original untouched, checkpoints and Undo already cover the copy | Good: nothing is lost when the agent errs | Adopt as the transport |
| D. Mounted host folder (read-only or read-write) | The sandbox mounts the real folder | Read-only still exposes every file in the tree, follows links the VM cannot judge, and leaks changes live; read-write lets injected text rewrite the real files and plant hooks | Fast and live, but the safest answer to "what could go wrong" is "everything in the tree" | Reject. The Stack also refuses a workspace outside its coding root, so D needs a Stack change that weakens its own check |

Recommended: A plus C. The admin defines roots (A); a person picks inside them; Home copies the folder in (C). B stays as the path for hosted repositories. D is out for this version.

Why not read-only D: a read-only mount makes the original the live data the agent reads, so a symlink or later change inside the tree is read through the sandbox's own kernel, and Home cannot scan what it did not copy. Copy-in lets Home refuse secrets, links and oversize trees before the agent starts, and costs only disk (capped).

What later serves other computers (parity decision 3; Skydive SC10 lists the extra questions that note must answer, and this note does not decide them):

- A root belongs to a host. The root record carries `host_id` (always `hub` now), and the session names `root_id` plus a relative path, never an absolute path. A second host adds roots with its own `host_id`, and the copy-in step becomes a transfer with its own safety design.
- The deny list, the copy filter (excluded names, no links, size limits, scan), the audit row and the "Runs in" fact are host-independent and reused.
- Nothing here makes a host path a wire field, so adding a computer later needs no migration of session records.
- Not decided here: how files reach another computer, which keys it holds, and what a person sees while an agent acts there.

## 4. Rules for the recommended design

Names below are proposed (`lib/codingImportRoots.ts`, `lib/codingImport.ts`, `routes/codingImport.ts`, all new). Where an existing helper does a job, it is reused, not copied (platform principle 1): `refusedReason` from `lib/folderBrowse.ts` for system roots, `workspaceFs.ts` for link-safe opens, `FILES_ALWAYS_EXCLUDED` from `lib/household/familyFiles.ts` for secret names, `scanTree` and `gitChildConfig` from `lib/gitHost.ts`, `lib/codingGitleaks.ts`, `lib/codingRedact.ts`.

**Who may use it.**

1. Every call needs `codingSessionRefusal(person)` to be null (`use:code` grant, Coding on, not paused, piece installed). A guest, a person without the grant and a deleted person get the household's own admission sentence. Per the owner decision, the Code agent follows the existing coding grant; the picker adds no second grant.
2. Roots are set by an admin only, in a household setting `coding.import_roots`, a list of `{id, label, path, host_id: "hub", people}`. `people` is `"adults"` or a list of person ids. The key is under the safety-relevant `coding.` prefix, so changes are logged like the other coding keys.
3. Every person also has one automatic root, `projects`, which is `<coding root>/<person>/projects` (the folder section 3.4 of the design record already names). Nobody else can see it.
4. A minor (child or teen) with the coding grant sees only `projects`. An admin may name that one minor in a root's `people` list through the per-person override C3 allows; the settings dialog says in plain words what the minor can then copy. A minor never picks, adds or sees the path of a root; the age and surface gates of chat rule 0 outrank this section. The teen and child floors of design section 3.7 apply to the copy as to any session (the floor 6 wording, "no household data", is the default C3 describes, and this is the one named override).

**Allowed roots.**

5. At save and at every import, each root's path is resolved with `realpath` and must be an absolute directory on a local volume. The saved realpath is stored; if it later differs (a link swapped, a volume gone), the root is refused until an admin re-saves it.
6. A root is refused when it is `/`, a user's home folder, `/Users`, `/Volumes` or a drive root, when it has fewer than two path parts, when it is or lies inside the deny list, or when any deny-list path lies inside it (the parent rule: a root may not be an ancestor of anything denied).
7. The deny list is computed at runtime from the live layout, never typed once: the real Home data directory and every class directory (`classDir("records")`, `classDir("models")` and the others chosen in setup), `<data>/keys`, the repo or install root (`repoRoot`), the Stack's data directory, `codingWorkspaceRoot()` (every person's workspaces), every NAS mount in `listNasMounts()`, the system roots `refusedReason` already knows, and the account's credential folders (`~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, `~/Library`, the login keychain folder). Adding a path to the list is allowed; removing one needs the architect.
8. The picker never accepts an absolute path, `..`, a NUL, a backslash or a drive letter. It takes `{root_id, relative}`. The relative path is normalized (Unicode NFC), resolved under the root's realpath, and must still lie inside it after `realpath`, with no component that is a link.

**Browsing.**

9. `GET /api/code/import/roots` returns `{id, label, writable: false}` per root the person may use. `GET /api/code/import/browse?root=&path=` returns subfolders only (never a file name), hides names starting with a dot, skips links and any folder the deny list refuses, caps the list at 500 and returns `has_git: boolean` for each. No response contains a host path.
10. Both routes are rate limited and write no log line with a label or path (rule 6a).

**Copy.**

11. The import runs on the hub, as a person's own click on the first message, never in the sandbox. Home walks the source with per-component `lstat` and opens each file with `O_NOFOLLOW`, then re-checks the opened file's identity (device and inode) against the path, the pattern `workspaceFs.ts` already uses.
12. It copies regular files and folders only. Symbolic links, sockets, devices, files with a link count above 1, and anything on another device are skipped and counted ("3 links were left out").
13. It never copies: `.git` (the whole folder, so hooks, `config` remotes and tokens, filters and LFS state stay behind), names in `FILES_ALWAYS_EXCLUDED`, `.env*`, `*.pem`, `*.key`, `*.kdbx`, `id_*`, `.ssh`, `.aws`, `.npmrc`, `.netrc`, `.DS_Store`, and the build and package folders `node_modules`, `.venv`, `venv`, `target`, `__pycache__`, `.gradle`. A `.gitmodules` file or an LFS-tracked file refuses the import with the same sentences `gitHost.ts` uses.
14. Limits: 20,000 files, 500 MB in all (`DEFAULT_MAX_REPO_BYTES`), 50 MB per file, depth 20, 60 seconds, and the person's `coding.storage_gb_per_person`. Over a limit the import stops, removes the partial copy and says which limit and what to do.
15. After the copy, Home runs the gitleaks scan over the copy. A finding blocks the session start with path and line, never the value, and the partial workspace is removed. The text-file credential check of `codingUpload.ts` runs per file as well.
16. Home then runs `git init` in the copy with `gitChildConfig` (hooks off, no file protocol), commits it as the baseline, and creates the session branch. The Changes tab diffs against that baseline. History of the original is not carried (stated in the person's words: "Only the files are copied, not the history").

**Mount mode and the brake.**

17. There is no mount. `coding-session.mounts` stays empty; the sandbox has its one mount, `/workspace`. Its network is unchanged. The brake is unchanged: `file_write` and `command` apply to the workspace only.
18. A new session record carries `repo: {kind: "hub_folder", path: "<root_id>/<relative>", base_branch, work_branch}`. The first path segment is the root id (a generated `croot-` id), so no spec change is needed. A parser in one place splits it; anything else is `bad_input`.
19. Phase 2 only (own verdict): "Apply to folder" is a new brake effect `apply_to_folder`. It is never an allowance (Skydive SC5 adds it to the list with `push` and `host_new`), never offered to a minor, and refuses unless the root is marked writable, the source tree hash still matches the one recorded at import, and the person confirmed a diff they saw.

**What the person sees.**

20. The "Runs in" sheet (C4, SC5) lists: Folder "Family projects / thermostat, copied on Dec 16, 312 files, 4.1 MB, the original is not changed"; Network none; Mode; Allowed for this session. The header's second line and `codeTranscript.ts` show the same label. A root removed later shows "(no longer shared)".
21. N2, "New session here", for a `hub_folder` session starts a fresh import from the source, never reuses the old workspace, and re-runs rules 1 to 16 with the person's current access. If the root was removed or the folder is gone, it starts empty and says so in one sentence.

**Audit and logs.**

22. Each import writes one `coding-event` for the person: `kind: "folder_import"`, detail `{root_id, relative, files, bytes, skipped, scan: "clean"}`. A refusal writes `folder_import_refused` with a reason code. Household logs carry only typed events with no person, path or label (rule 6a): `coding.folder_imported` and `coding.folder_refused` with a reason code. An admin sees roots they set, not who imported what (NO-CROSS-USER-VISIBILITY-01).

**Undo and session end.**

23. Undo in phase 1 is the existing checkpoints (`snapshot` and `restoreCheckpoint`) plus delete the session, because the original is never written. A deleted session's workspace goes with the trash window and the `coding.workspace_days` expiry (30 days, notice three days before), unchanged.
24. In phase 2, "Apply to folder" first copies each file it will overwrite or delete into `<root>/.maipai-undo/<session>/` (a root's own folder, excluded from browsing), so an Undo button restores them; it writes only paths the walker in rule 11 allows and never `.git`.

## 5. Conflicts and supersedes

Rule check (`docs/design/RULES.md`; nothing here needs a rule change, so there is no `NEEDS-RULE-CHANGE`):

| Rule | How it applies |
|---|---|
| Chat rule 0 (age and surface gates outrank) | Holds. A minor sees `projects` only unless an admin names them. Nothing loosens a child or teen protection |
| C3 (a role is a preset; an admin may override) | The one named override: an admin may widen a minor's roots per person. It is a default-off per-person key, not the minor's choice. The design record's floor 6 ("no household data", "whatever their grant says") conflicts with this and is superseded below |
| C7 (feature access is also by person) | The picker follows the coding grant; no new feature row |
| C11 (only a person or an automated check locks something) | The deny list is an automated check and roots are set by a person; no hidden lock |
| Chat rule 1 (no word rule decides) | Not touched: copy filtering is by file name and path match on typed fields for secrets, not by reading wording to decide meaning. The brake reads typed fields only |
| Rule 6a (no title, path or label in logs or admin views) | Logs carry reason codes only; admin sees root labels they wrote, not use |
| Rule 9 (kit Elements as shipped) | The kit `FolderPicker` lists a folder tree; if it cannot list by `{root_id, relative}` and show a root label, add a prop in `commons` first (own worktree, own tag). No `className` shape overrides, no Home wrapper |
| Rule E6 (a minor's list) | Unchanged. Engine parts for a minor are untouched |
| Platform principles 1 and 4 | One deny-list function, one copy walker, one parser for `path`; `folderBrowse.ts`'s refusal helper is reused, not duplicated |
| PRIVACY.md, CREDENTIALS.md | No outbound connection. Tokens in `.git/config` never reach the copy. No credential is written to the workspace |

### Supersedes

- `docs/design/local-coding-2026-10-17.md` section 3.4 "Filesystem": replaces the planned read-only "Add a folder from Home" mount with copy-in from admin roots. The `mounts` field of `coding-session` stays in the spec, empty, and is not built.
- The same note, section 3.4 "Git connections": "a hub folder repository is a path under household storage that the person may read" becomes "a root id plus a relative path inside a root the admin shared with that person".
- The same note, section 3.7 floor 6 (a minor never gets a household folder): default unchanged; an admin may name a minor on one root (C3). Without that override a minor still gets only `projects`.
- The same note, section 8: "only four destructive actions" becomes five in phase 2 (`apply_to_folder`); phase 1 adds none.
- `docs/plans/code-web-parity-2026-12-15.md` item N1: "readable household folders" becomes "admin-shared roots and My projects"; its failing test stays, with `path` as `<root_id>/<relative>`. N2 gains rule 21.
- `docs/plans/skydive-control-2026-12-15.md` SC5: `apply_to_folder` joins the effects that can never be an allowance.

## 6. Tests and work items

Failing-first tests (acceptance for each rule; each is red until its slice lands):

| Test | File | Asserts |
|---|---|---|
| `refuses_roots_that_hold_home_data` | `backend/tests/codingImportRoots.test.ts` | Saving a root equal to, above or inside the data directory, a class directory, `keys/`, `repoRoot`, the Stack data directory, the coding root or a NAS mount is refused (rules 6, 7) |
| `refuses_broad_roots` | same | `/`, a home folder, `/Users`, `/Volumes`, a drive root and a one-part path are refused |
| `root_drift_is_refused` | same | A root whose realpath changed after save is refused at import until re-saved (rule 5) |
| `browse_takes_root_and_relative_only` | `backend/tests/codingImportRoutes.test.ts` | Absolute path, `..`, NUL, backslash, an encoded `..` and a link component all give 400 or 403; no response holds a host path; no file names appear (rules 8, 9) |
| `browse_hides_links_dotfolders_denied` | same | A link to `~/.ssh`, a `.git` folder and a denied folder are absent from the listing |
| `access_follows_coding_grant` | same | A guest, an ungranted minor and a person with Coding off get the admission sentence from both routes (rule 1) |
| `minor_sees_projects_only` | same | A granted teen lists only `projects`; naming them on a root lists it; removing the name removes it (rule 4) |
| `copy_skips_links_secrets_git` | `backend/tests/codingImport.test.ts` | A tree with a link to a key, a hard link, a `.env`, a `.pem`, a `.git/config` with a token and `node_modules` copies none of them, and counts the skipped (rules 12, 13) |
| `copy_survives_swap_race` | same | A folder swapped for a link between the walk and the open (test hook, as `workspaceFs.ts` has) copies nothing from outside (rule 11) |
| `copy_limits_stop_clean` | same | Over each limit leaves no partial workspace and returns the limit's sentence (rule 14) |
| `scan_blocks_secret` | same | A file with a planted key blocks the start with path and line and no value in the message, the log or the event (rule 15) |
| `baseline_commit_has_no_hooks` | same | The copy is a repo with one baseline commit, hooks path off; a `.githooks` file in the source never runs (rule 16) |
| `session_record_carries_root_path` | `backend/tests/codingSessionsRoutes.test.ts` | A session created with `hub_folder` stores `<root_id>/<relative>`, never an absolute path; a path with an unknown root is `bad_input` (rule 18) |
| `audit_row_and_logs` | `backend/tests/codingImport.test.ts` | One `folder_import` event with counts; the household log line holds a reason code and no path or label (rule 22) |
| `new_session_here_reimports` | `frontend/src/apps/code/newSession.test.tsx` | N2 on a folder session posts a new import, reuses no workspace, and shows the empty fallback when the root is gone (rule 21) |
| `picker_shows_labels_not_paths` | same | The chip and "Runs in" show the label and relative path; no `/` host path appears in the DOM (rules 9, 20) |
| `apply_is_never_an_allowance` (phase 2) | `backend/tests/toolBrake.test.ts` | `apply_to_folder` returns `confirmation_required` in every mode, never `do`, and never offers a session scope |

Work items (whole slices; risky surface, so each needs the full `check.sh` under the machine lock and `code-review` at medium, and the architect verdict first):

- **H1, roots and safe browse** (M, `home` backend). New `lib/codingImportRoots.ts` (deny list, root validation, the `<root_id>/<relative>` parser, realpath walk), new `routes/codingImport.ts` (roots, browse), the `coding.import_roots` and per-person root keys in `backend/src/settings/`, the admin editor in Settings, Coding. Tests: the first seven rows. Fits the local coder (`pi-lane run`, Max): one module and one route with a precise test list, then read the diff and run the tests and gate; Codex first by the routing rule. The settings editor stays with Codex or the session that holds the context.
- **H2, the copy engine and session seeding** (L, `home` backend; after H1). New `lib/codingImport.ts` (walker, filters, limits, scan, baseline `git init`), `lib/codingSessions.ts` (validate `hub_folder`), `lib/codingSandbox.ts` or the turn start (seed the workspace before the sandbox starts), `lib/codingEvents.ts` (the two event kinds). Tests: the next seven rows. This is the hard slice: the local coder can try it, with two failed attempts escalating to Codex, and only with the swap-race hook specified in the brief.
- **H3, the picker and "Runs in"** (M, `home` frontend; after H1, and H2 for the real copy). `NewSession.tsx` (the Folder chip), `codeApi.ts`, the kit `FolderPicker` prop if needed (commons slice first), `SessionView.tsx` footer facts, N2's rule 21. Preview at 1440 and 390 on the workbench and judge the screenshots before handing over. UI judgment: Codex or the session, not the local coder.
- **H4, Apply to folder** (phase 2, own architect verdict; needs `apply_to_folder` in the brake and a writable-root flag). Not started until Jesse asks. Writes host files, so it is a separate design check even though rules 19 and 24 sketch it.
- **H5, other computers** (separate safety note, parity decision 3 and Skydive SC10). Reuses rules 5 to 16 and 22; adds how files reach another host, what keys it holds and what is shown while an agent acts.

Order: H1, then H2, then H3; H4 and H5 are separate decisions.

## 7. Decisions (owner answered 2026-12-16)

These override the earlier sections of this note where they differ.

1. **Each person has their own folder. There are no shared roots.** The picker browses only the signed-in person's own projects folder. Drop the admin-defined shared roots, the per-root grants and their settings screen. A root keeps a `host_id` so a second computer can be added later.
2. **No child or teen distinction.** A person who has the coding grant gets the same picker as anyone else, in their own folder. Drop the minor-specific override. The chat safety floors for minors are unchanged.
3. **The long-term design is apply back, chosen by the note's author on the owner's instruction for the right long-term answer.** The session works on a copy. When it finishes, the person reviews the diff and presses Apply, which writes only into their own folder, all or nothing, after a snapshot that Undo restores. It refuses if the original changed since the copy was made, and shows what changed. A patch download stays as a fallback, not the main path. Apply is its own slice after import, with its own architect verdict because it writes real files on the hub.
