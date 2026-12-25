---
title: Robot SSH password, shown once and revealed on request
description: How Home hands the admin the SSH password it generates for a paired robot.
---

# Robot SSH password

When pairing rotates a robot off its vendor password, Home generates a new one and stores it encrypted in `robot_credentials`. The admin needs it to sign in to the robot (for example to install the narrow root helper), so Home shows it twice over.

- **Once at rotation.** `POST /api/devices/:id/rotate-robot-password` returns `newPassword` in that one response (`Cache-Control: no-store`). The UI shows it in a dialog with a Copy button, a warning, and an "I saved it" tick that must be set before Done works. No later device read, status read or list carries it.
- **On request.** `POST /api/devices/:id/reveal-robot-password` with `{ secret }`, shown as **Show saved robot password** on the robot's Access tab. The caller proves their own PIN or password on every call (same lockout and IP throttle as sign-in), is limited to 5 reveals then one per minute, and gets the password in a `no-store` response. The page holds it only while its dialog is open.
- **Who.** Owner and admin only, the same gate as rotating. Every other role gets 403 before any passcode check.
- **Audit.** Each reveal writes a `robot_password_reveals` row: device id, the actor's role, time. No person id (RULES 6a) and never the password.
- **Never** in logs, errors, OpenAPI examples or the audit.

Tests: `backend/tests/devices.test.ts` (rotation and reveal), `frontend/src/apps/settings/RobotPasswordShown.test.tsx`.
