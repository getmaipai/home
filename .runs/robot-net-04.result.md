ROBOT-NET-04 result
Date: 2026-12-22
Worktree: home-keen-panda-robot-net-04
Spec pin: spec-v0.1.587 applied
Routes now source definitions from the spec ROBOT_ROUTES export.
Robot authorization allows control routes plus declared capability grants.
Quick Connect rejects unsupported non-hosted robot capabilities.
Hosted robot announcements are ignored after hosted-secret matching.
Migration 0267 adds mic, speaker, screen, camera to hosted StackChan rows.
Changed-file tests: PASS, 7 files.
First test run: failed on hosted no_vendor_login announcement; corrected.
Full check: FAIL in preflight before code checks.
Cause: pinned Commons UI directory is version 0.5.985, requested tag 0.5.989.
Not completed: approval flow does not display announced capabilities.
Not verified: no camera denial test or migration idempotence test was added.
