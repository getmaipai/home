# Hub folder picker for Code sessions: safety design (2026-12-16)

Let a person start a Code session from a folder on the hub, but never let the agent touch that folder. The picker browses only the signed-in person's own projects folder, Home copies the chosen folder into the session's sandbox workspace, and the original changes only when the person presses Apply. No host mount in this version.

Page type: design plan (a working record, never published as a docs page). Audience: developer. Status: proposed, owner decisions (section 7) and architect review fixes applied (item `HUB-FOLDER-PICKER-2026-12-16`). Nothing here is built. Read from this worktree at `202b508d1`; nothing fetched.

## 1. What the person wants

In the New session page (`frontend/src/apps/code/NewSession.tsx`), the person wants to say "work on my thermostat project" and pick that folder, instead of starting empty or reusing another session's repository ("New session here", W1-C, N2). In plain words:

- A chip under the composer reads "Folder". It opens "My projects", the person's own projects folder on the hub, and nothing else.
- The folder starts empty. The person uploads a folder or an archive into it in the Code app.
- The person opens folders (folders only, no file names) and chooses one. The chip shows "My projects / thermostat".
- On the first message Home copies the folder into the session, says "Copied 312 files (4.1 MB). The original is not changed", and the session works on the copy.
- The Changes tab shows what the agent changed against the copy. To get the work back, the person reads the diff and presses Apply (a later slice). A patch download is the fallback.
- "Runs in" (parity C4, Skydive SC5) names the folder by its label and relative path, never the host path.

What exists today (checked in this worktree): `repo.kind: "hub_folder"` is in the spec shape and `codeApi.ts`, and `codeTranscript.ts` prints it, but no backend code reads `repo.path`. `createCodingSession` accepts any `path` string unchecked. Nothing seeds a workspace from a repository either: `cloneIntoWorkspace` (`lib/gitHost.ts`) has no caller, and `codingSandbox.ts` only `mkdir`s `<coding root>/<person>/<session>/work`. The Stack mounts a workspace only inside its own coding root (`STACK_CODING_ROOT`), so a host folder outside it cannot be mounted today. `docs/design/local-coding-2026-10-17.md` section 3.4 once planned a read-only "Add a folder from Home" mount (`mounts`, household storage file ids); it is unbuilt. `lib/folderBrowse.ts` (the setup wizard's picker) lists the whole machine from the home folder, refusing only system roots and the program folder, and is not safe for this (section 2).

## 2. Threat model

The hub process can read everything the hub's account can: the database, the keystore, mail credentials, every person's files. A picker turns "which folder" into a question a person, a minor, or text the agent read can steer. Strongest attack per surface:

| Surface | What is at risk | Strongest attack | Control (rules in section 4) |
|---|---|---|---|
| Secrets in the chosen folder | `.env`, SSH and cloud keys, `.git/config` with a token in a remote URL | An honest project folder holds a key; the agent reads it and, with hosts allowed, sends it out | Upload and copy exclude secret names and `.git`; gitleaks blocks with path and line |
| Home's database and keystore | `hub.db`, `keys/`, tokens, mail credentials under the data directory | A crafted path or a link climbs from the projects folder, which sits inside the data layout, to the keystore | Only a relative path is accepted; one folder is exempt from the deny list and nothing above it |
| Other people's data on a shared hub | Other persons' projects and workspaces, household files, NAS mounts | Willow's session names `../<other person>/projects` or a link to it | The root is built from the signed-in person's id, never from the request |
| System folders | `/System`, `/etc`, `/Users`, `/Volumes`, `~/Library`, `~/.ssh` | Browse upward with `..` or an absolute path to `/` | No absolute paths accepted; `..` refused |
| Symlinks and traversal | Any file the hub can read | A link in the projects folder points at `~/.ssh/id_rsa`; a folder is swapped for a link between the check and the copy; a hard link or mount point crosses a boundary | Links are never followed or copied; per-component `lstat`, `O_NOFOLLOW`, identity re-check after open; same device only; files with a link count above 1 skipped |
| An uploaded archive | Any file the hub can write | An entry named `../../keys/x`, a link entry, or a small archive that unpacks to many gigabytes | Entries are checked one by one before writing; limits count unpacked bytes (rule 7) |
| The agent running on a mounted host folder | The real files, with no checkpoint | Prompt injection in a README tells the agent to delete or rewrite the folder, or to plant a git hook or a `.env` loader that runs on the host | No mount. The agent works on a copy inside the sandbox; the only way back to the original is a person's Apply |
| The import itself as a weapon | Disk, time, other sessions | A huge tree fills the disk or stalls the hub | Hard limits on files, bytes, depth and time; storage cap per person |

Not a threat here because it is already closed: the agent's network (policy `none`, host-only, no resolver), git credentials (never in the sandbox), and push and pull request (person's click behind the tool brake, `lib/toolBrake.ts`).

## 3. Options on merit

| Option | What it is | Safety | Fit for the person | Verdict |
|---|---|---|---|---|
| A. Shared folders an admin lists | The picker browses folders set up for the household | Strong, but needs grants, a settings screen and rules about who sees what | Familiar folders, shared by several people | Rejected by the owner (decision 1) |
| B. Known git repositories | Pick from repositories Home already knows (Gitea or imported); no host browsing | Strongest: no host path ever | Only repos already on a git host; no scratch folder, no unpushed work | Keep as the existing path (git connections), unchanged; not a replacement |
| C. Own projects folder, copied into the sandbox | Home copies the chosen folder into `<coding root>/<person>/<session>/work` | Strong: the agent sees a copy, and checkpoints and Undo already cover the copy | Good: nothing is lost when the agent errs | Adopt |
| D. Mounted host folder (read-only or read-write) | The sandbox mounts the real folder | Read-only still exposes every file in the tree, follows links the VM cannot judge, and leaks changes live; read-write lets injected text rewrite the real files and plant hooks | Fast and live, with the whole tree at risk | Reject. The Stack also refuses a workspace outside its coding root, so D needs a Stack change that weakens its own check |

Recommended: C. The person picks a folder inside their own projects folder and Home copies it in. B stays as the path for hosted repositories. D is out for this version.

Why not read-only D: a read-only mount makes the original the live data the agent reads, so a symlink or later change inside the tree is read through the sandbox's own kernel, and Home cannot scan what it did not copy. Copy-in lets Home refuse secrets, links and oversize trees before the agent starts, and costs only disk (capped).

What later serves other computers (parity decision 3; Skydive SC10 lists the extra questions that note must answer, and this note does not decide them):

- The root carries `host_id` (always `hub` now). The session names a relative path, never an absolute path. A second computer adds a root with its own `host_id`, and the copy-in step becomes a transfer with its own safety design.
- The copy filter (excluded names, no links, size limits, scan), the audit row and the "Runs in" fact are host-independent and reused.
- Nothing here makes a host path a wire field, so adding a computer later needs no migration of session records.
- Not decided here: how files reach another computer, which keys it holds, and what a person sees while an agent acts there.

## 4. Rules for the recommended design

Names below are proposed (`lib/codingImportRoots.ts`, `lib/codingImport.ts`, `routes/codingImport.ts`, all NEW). Where an existing helper does a job, it is reused, not copied (platform principle 1): `refusedReason` from `lib/folderBrowse.ts` for system roots, `workspaceFs.ts` for link-safe opens, `FILES_ALWAYS_EXCLUDED` from `lib/household/familyFiles.ts` for secret names, `scanTree` and `gitChildConfig` from `lib/gitHost.ts`, `lib/codingGitleaks.ts`, `lib/codingRedact.ts`.

**Who may use it.**

1. Every call needs `codingSessionRefusal(person)` to be null (`use:code` grant, Coding on, not paused, piece installed). A guest, a person without the grant and a deleted person get the household's own admission sentence. The picker adds no second grant.
2. Each person has one root, `projects`, which is `<coding root>/<person>/projects` (design record section 3.4). `<person>` is the signed-in person's id, never a request field. There are no shared roots, no per-root grants and no settings screen for roots. The picker is the same for every person who has the grant.
3. Every minor floor of the local-coding design section 3.7 stays, for the copy, the upload and Apply as for any session: the output gate, no reasoning, the topic block, crisis resources, the real-danger alert, no household data, no internet beyond the grant, no web fetch, key limits and the per-request re-check. The age and surface gates of chat rule 0 outrank this note.

**The folder.**

4. Home creates the person's `projects` folder on first use (the first browse or upload), readable and writable by the hub's account only. Nothing else in the backend creates or fills it today.
5. The folder is resolved with `realpath` at every use and must equal `<realpath of the coding root>/<person>/projects`, a real directory on a local volume. A link in its place is refused.
6. The deny list is computed at runtime from the live layout: the Home data directory and every class directory chosen in setup, `<data>/keys`, the install root (`repoRoot`), the Stack's data directory, `codingWorkspaceRoot()`, every NAS mount in `listNasMounts()`, the system roots `refusedReason` knows and the account's credential folders (`~/.ssh`, `~/.aws`, `~/.config`, `~/.gnupg`, `~/Library`, the login keychain folder). The projects folder sits inside some of these (the coding root, and the data directory above it), so exactly the signed-in person's `projects` folder and what is inside it is exempt from the entries that contain it. Nothing above it and no sibling is exempt, and a denied path that lies inside it (a NAS mount, say) is still refused. Adding an entry is allowed; removing one needs the architect.

**Upload.**

7. Files get in through an upload in the Code app, web first: a folder, or one `.zip` or `.tar.gz` archive, into a new subfolder of `projects`. It never replaces an existing folder. Unpacked content has the limits of rule 12. Each entry is checked before it is written: an absolute path, `..`, a backslash, a link, a hard link or a device refuses the upload.
8. The upload applies the copy step's name filter (rule 11) and the gitleaks and credential scans (rule 13) in a staging folder outside `projects`, and moves the result into place only when all pass. A refusal removes the staging folder and says what to do.
9. A git clone by URL is not in this version: this note makes no outbound connection. Hosted repositories stay on the existing git connections, under their own rules.

**Browsing.**

10. `GET /api/code/import/browse?path=` returns `host_id` and subfolders only (never a file name), hides names starting with a dot, skips links and any denied folder, caps the list at 500 and returns `has_git: boolean` for each. It takes a relative path only: an absolute path, `..`, a NUL, a backslash or a drive letter is refused. The path is normalized (Unicode NFC), resolved under the root, and must still lie inside it after `realpath`, with no component that is a link. No response contains a host path. Browse and upload are rate limited and write no log line with a label or path (rule 6a).

**Copy.**

11. It never copies `.git` (the whole folder, so hooks, `config` remotes and tokens, filters and LFS state stay behind), names in `FILES_ALWAYS_EXCLUDED`, `.env*`, `*.pem`, `*.key`, `*.kdbx`, `id_*`, `.ssh`, `.aws`, `.npmrc`, `.netrc`, `.DS_Store`, or the build and package folders `node_modules`, `.venv`, `venv`, `target`, `__pycache__`, `.gradle`. A `.gitmodules` file or an LFS-tracked file refuses the import with the same sentences `gitHost.ts` uses. The names in this list match a whole file or folder name or the listed pattern, never a substring of a longer name, so a file such as `tokenizer.py` is kept.
12. Limits: 20,000 files, 500 MB in all (`DEFAULT_MAX_REPO_BYTES`), 50 MB per file, depth 20, 60 seconds, and the per-person storage cap (`coding.storage_gb_per_person` in the design record; no such key is in `backend/src` today). Over a limit the step stops, removes the partial result and says which limit and what to do.
13. After the copy, Home runs the gitleaks scan over it. A finding blocks the session start with path and line, never the value, and the partial workspace is removed. The text-file credential check of `codingUpload.ts` runs per file as well.
14. The import runs on the hub, as a person's own click on the first message, never in the sandbox. Home walks the source with per-component `lstat`, opens each file with `O_NOFOLLOW`, then re-checks the opened file's identity (device and inode) against the path, the pattern `workspaceFs.ts` already uses. Regular files and folders only: links, sockets, devices, files with a link count above 1 and anything on another device are skipped and counted ("3 links were left out").
15. Home then runs `git init` in the copy with `gitChildConfig` (hooks off, no file protocol), commits it as the baseline, creates the session branch, and records a manifest (relative path and content hash of each copied file) outside the sandbox. The Changes tab diffs against the baseline. History of the original is not carried ("Only the files are copied, not the history").

**Mount mode and the record.**

16. There is no mount. `coding-session.mounts` stays empty; the sandbox has its one mount, `/workspace`. Its network is unchanged. The brake is unchanged: `file_write` and `command` apply to the workspace only.
17. A new session record carries `repo: {kind: "hub_folder", path: "projects/<relative>", base_branch, work_branch}`, so no spec change is needed. A parser in one place splits it; anything else is `bad_input`.

**Apply (its own slice, with its own architect verdict).**

18. The person reviews the diff and presses Apply, which writes only into the folder the session was copied from, inside their own `projects`. It is a brake effect `apply_to_folder`, never an allowance (Skydive SC5 lists it with `push` and `host_new`).
19. Apply is all or nothing, after a snapshot that Undo restores. It refuses if the original changed since the copy, and shows what changed. A patch download is the fallback.
20. Apply's own architect verdict must cover at least: crash-safe all-or-nothing behavior (a stop or power loss part way leaves the folder fully old or fully new after restart, and the snapshot survives); rechecking each target for changes at write time, not only when Apply starts; and never deleting a file that was not copied (skipped secrets, links, `.git` and package folders stay as they are, and only a path in the manifest, shown as deleted in the diff, may be removed).

**What the person sees.**

21. The "Runs in" sheet (C4, SC5) lists: Folder "My projects / thermostat, copied on Dec 16, 312 files, 4.1 MB, the original is not changed"; Network none; Mode; Allowed for this session. The header's second line and `codeTranscript.ts` show the same label. A folder that is gone shows "(no longer there)".
22. N2, "New session here", for a `hub_folder` session starts a fresh import from the source, never reuses the old workspace, and re-runs the checks with the person's current access. If the folder is gone, it starts empty and says so in one sentence.

**Audit and logs.**

23. Each import writes one `coding-event` for the person: `kind: "folder_import"`, detail `{relative, files, bytes, skipped, scan: "clean"}`. A refusal writes `folder_import_refused` with a reason code. Household logs carry only typed events with no person, path or label (rule 6a): `coding.folder_imported` and `coding.folder_refused` with a reason code. No admin sees who imported or uploaded what (NO-CROSS-USER-VISIBILITY-01).

**Undo and session end.**

24. Before Apply, Undo is the existing checkpoints (`snapshot` and `restoreCheckpoint`) plus deleting the session, because the original is not written. A deleted session's workspace goes with the trash window and the `coding.workspace_days` expiry of the design record, unchanged. Deleting a session never deletes anything in `projects`.
25. The Apply snapshot is kept outside `projects` and outside the sandbox mount. How long it is kept is part of Apply's verdict.

## 5. Conflicts and supersedes

Rule check (`docs/design/RULES.md`; nothing here needs a rule change, so there is no `NEEDS-RULE-CHANGE`):

| Rule | How it applies |
|---|---|
| Chat rule 0 (age and surface gates outrank) | Holds. All section 3.7 minor floors stay; nothing loosens a child or teen protection |
| C3 (a role is a preset; an admin may override) | No new key and no override: the picker is the same for every person with the grant |
| C7 (feature access is also by person) | The picker follows the coding grant; no new feature row |
| C11 (only a person or an automated check locks something) | The deny list is an automated check; no hidden lock |
| Chat rule 1 (no word rule decides) | Not touched: filtering is by file name and path match for secrets, not by reading wording to decide meaning. The brake reads typed fields only |
| Rule 6a (no title, path or label in logs or admin views) | Logs carry reason codes only; admins see no use |
| Rule 9 (kit Elements as shipped) | If the kit `FolderPicker` cannot list by relative path and show a label, add a prop in `commons` first (own worktree, own tag). No `className` shape overrides, no Home wrapper |
| Rule E6 (a minor's list) | Unchanged. Engine parts for a minor are untouched |
| Platform principles 1 and 4 | One deny-list function, one walker and filter for upload and copy, one parser for `path`; `folderBrowse.ts`'s refusal helper is reused |
| PRIVACY.md, CREDENTIALS.md | No outbound connection. Tokens in `.git/config` never reach the copy. No credential is written to the workspace |

### Supersedes

- `docs/design/local-coding-2026-10-17.md` section 3.4 "Filesystem": replaces the planned read-only "Add a folder from Home" mount with copy-in from the person's own projects folder. The `mounts` field of `coding-session` stays in the spec, empty, and is not built.
- The same note, section 3.4 "Git connections": "a hub folder repository is a path under household storage that the person may read" becomes "a folder inside the person's own coding projects folder".
- The same note, section 3.7: nothing is superseded. All minor floors stay.
- The same note, section 3.3, "Push branch for a hub folder": there is no push branch for an imported folder. Work goes back through Apply or a patch download.
- The same note, section 8: "only four destructive actions" becomes five when Apply lands (`apply_to_folder`).
- `docs/plans/code-web-parity-2026-12-15.md` item N1: "readable household folders" becomes "My projects"; its failing test stays, with `path` as `projects/<relative>`. N2 gains rule 22.
- `docs/plans/skydive-control-2026-12-15.md` SC5: `apply_to_folder` joins the effects that can never be an allowance.

## 6. Tests and work items

Before H2: add `folder_import` and `folder_import_refused` to the `coding-event` kinds in `commons/spec`, tagged and pinned (spec first).

Failing-first tests (each is red until its slice lands):

| Test | File | Asserts | Slice |
|---|---|---|---|
| `projects_created_on_first_use` | `backend/tests/codingImportRoots.test.ts` NEW | The first browse creates the signed-in person's folder and no other (rule 4) | H1 |
| `only_own_projects_is_exempt` | same | Their `projects` folder is accepted; the data directory, the coding root, their session workspaces, another person's `projects`, `keys/` and a NAS mount inside `projects` are refused (rules 2, 5, 6) | H1 |
| `browse_takes_relative_only` | `backend/tests/codingImportRoutes.test.ts` NEW | Absolute path, `..`, NUL, backslash, an encoded `..` and a link component give 400 or 403; no response holds a host path or a file name; links and dot folders are absent (rule 10) | H1 |
| `access_follows_coding_grant` | same | A guest, an ungranted minor and a person with Coding off get the admission sentence; a granted teen gets the same listing shape as an adult (rules 1, 2) | H1 |
| `upload_refuses_escapes_and_secrets` | `backend/tests/codingImport.test.ts` NEW | An archive with `..`, a link entry or a planted key leaves nothing in `projects`; limits count unpacked bytes; an existing folder is not replaced (rules 7, 8) | H2 |
| `copy_skips_links_secrets_git` | same | A link to a key, a hard link, a `.env`, a `.pem`, a `.git/config` with a token and `node_modules` are not copied, and are counted (rules 11, 14) | H2 |
| `copy_survives_swap_race` | same | A folder swapped for a link between the walk and the open (test hook, as `workspaceFs.ts` has) copies nothing from outside (rule 14) | H2 |
| `copy_limits_stop_clean` | same | Over each limit leaves no partial workspace and returns the limit's sentence (rule 12) | H2 |
| `scan_blocks_secret` | same | A planted key blocks the start with path and line and no value in the message, log or event (rule 13) | H2 |
| `baseline_has_no_hooks_and_a_manifest` | same | One baseline commit, hooks off; a `.githooks` file in the source never runs; the manifest lists each copied file (rule 15) | H2 |
| `session_record_carries_projects_path` | `backend/tests/codingSessionsRoutes.test.ts` | `hub_folder` stores `projects/<relative>`, never an absolute path; anything else is `bad_input` (rule 17) | H2 |
| `audit_row_and_logs` | `backend/tests/codingImport.test.ts` | One `folder_import` event with counts; the household log line holds a reason code and no path or label (rule 23) | H2 |
| `picker_shows_labels_not_paths` | `frontend/src/apps/code/newSession.test.tsx` NEW (created by parity N1) | The chip and "Runs in" show the label and relative path; no host path appears in the DOM (rules 10, 21) | H3 |
| `new_session_here_reimports` | same | N2 on a folder session posts a new import and shows the empty fallback when the folder is gone (rule 22) | H3 |
| `apply_is_never_an_allowance` | `backend/tests/toolBrake.test.ts` | `apply_to_folder` returns `confirmation_required` in every mode and never offers a session scope (rule 18) | Apply |
| `apply_all_or_nothing` | `backend/tests/codingApply.test.ts` NEW | A stop part way recovers to fully old or fully new; a change to a target during Apply refuses; skipped files are never deleted; Undo restores the snapshot (rules 19, 20) | Apply |

Work items (whole slices; risky surface, so each needs the full `check.sh` under the machine lock and `code-review` at medium, and the architect verdict first):

- **H1, the projects folder and safe browse** (M, `home` backend). NEW `lib/codingImportRoots.ts` (create on first use, deny list with the one exemption, the `projects/<relative>` parser, realpath walk) and NEW `routes/codingImport.ts` (browse). Fits the local coder (`pi-lane run`): one module and one route with a precise test list, then read the diff and run the tests and gate; the routing rule's order applies.
- **H2, upload, copy and session seeding** (L, `home` backend; after H1). NEW `lib/codingImport.ts` (walker and filters shared by upload and copy, limits, scan, baseline, manifest), `routes/codingImport.ts` (upload), `lib/codingSessions.ts` (validate `hub_folder`), `lib/codingSandbox.ts` or the turn start (seed the workspace before the sandbox starts), `lib/codingEvents.ts` (the two event kinds). This is the hard slice: two failed local-coder attempts escalate to Codex, and the brief specifies the swap-race hook. The archive reader is chosen here, with a dependency and license check.
- **H3, the picker, the upload control and "Runs in"** (M, `home` frontend; after H2 and parity N1). `NewSession.tsx` (the Folder chip and upload), `codeApi.ts`, a kit `FolderPicker` prop if needed (commons slice first), `SessionView.tsx` footer facts, rule 22. Preview at 1440 and 390 on the workbench and judge the screenshots.
- **Apply** (after H3; its own architect verdict because it writes real files on the hub). Rules 18 to 20 and 25: the diff review, `apply_to_folder` in `lib/toolBrake.ts`, NEW `lib/codingApply.ts`, the patch download fallback.

Order: H1, H2, H3, then Apply. Another computer is a separate safety note (parity decision 3 and Skydive SC10); it reuses rules 10 to 15 and 23.

## 7. Decisions (owner answered 2026-12-16)

The sections above follow these.

1. **Each person has their own folder. There are no shared roots.** The picker browses only the signed-in person's own projects folder. Drop the admin-defined shared roots, the per-root grants and their settings screen. A root keeps a `host_id` so a second computer can be added later.
2. **No child or teen distinction.** A person who has the coding grant gets the same picker as anyone else, in their own folder. Drop the minor-specific override. The chat safety floors for minors are unchanged.
3. **The long-term design is apply back, chosen by the note's author on the owner's instruction for the right long-term answer.** The session works on a copy. When it finishes, the person reviews the diff and presses Apply, which writes only into their own folder, all or nothing, after a snapshot that Undo restores. It refuses if the original changed since the copy was made, and shows what changed. A patch download stays as a fallback, not the main path. Apply is its own slice after import, with its own architect verdict because it writes real files on the hub.
