---
title: Connect your services
description: Connect Frigate, Home Assistant, Plex and a storage box so Home can answer questions about them.
type: how-to
audience: user
---

# Connect your services

Connect Frigate, Home Assistant, Plex or a storage box such as a NAS, and Home can answer questions about your cameras, your house, your media and your drives. Each one takes about five minutes. Home starts read-only.

## Add a service

1. Open **Settings**, then **Integrations**, then **Add**.
2. Look under **Found on your network**. Home lists services it finds, such as "Home Assistant: Main house". Choose **Set up** on one, or **Ignore** to hide it. Home never connects to anything you did not confirm.
3. If nothing was found, pick a type and type the address you open it at, such as `frigate.local`. Home only accepts addresses inside your home network.
4. Sign in the way the service asks (see below).
5. Choose what Home may use: cameras, rooms and devices, libraries or drives.
6. Read the Test line, then choose **Done**. Home offers the new tool from your next message.

Home keeps passwords and tokens in its credentials center. You can't read them back, and they never appear in chat.

## What the Test line says

The Test line is one sentence about the connection. For example: "Connected as viewer. Frigate 0.18.4, 6 cameras, faces on, plates on, search on." It tells you which account Home uses and what the service can do. Home offers only the things that will work.

If the test fails, you see one of these messages with a next step:

- **Can't reach it.** Check the address and that the service is on.
- **Sign-in didn't work.** Re-enter the user name and password or paste a new token.
- **Needs a 2-factor code.** Type the code from your authenticator. Home asks once and remembers the device.
- **Certificate not pinned.** The service uses its own certificate. Check the fingerprint shown matches the one on the service, then choose **Pin**. Home never skips the check.
- **Too old.** Update the service, then test again.
- **Account has too much access.** Home works, but make a smaller account (see below) and sign in with that.

## Frigate

Use a Frigate account with the viewer role, on port 8971. This works whether Frigate sign-in is on or off. Viewers can see events and cameras but can't change anything.

If you give an address that ends in `:5000`, Test shows a warning. That port has no sign-in and gives full control to anyone who reaches it, so move to port 8971. Self-signed certificates show a fingerprint to pin. If the address starts with `http`, there is nothing to pin.

Face names come from Frigate's own labels. Home reports what Frigate matched ("Frigate matched: Sam") and never works out who someone is itself. Only adults get face names, and names are not saved to Home's memory.

## Home Assistant

Choose **Sign in with Home Assistant**. Home opens Home Assistant's sign-in page, the same one its phone app uses. Sign in with a separate account that is not an admin. That account can read states and run devices, and can't change Home Assistant's settings.

If you prefer, paste a long-lived token instead. Test warns when the account is an admin. Because a non-admin account can't read Home Assistant's voice-exposure list, you pick which rooms and devices Home may use yourself.

## Plex

Choose **Sign in with Plex**, or paste a token if you want Home to stay away from plex.tv. Sign-in contacts plex.tv only during setup.

Each adult links their own Plex account, so Plex's own sharing rules decide what Home can see for them. Use the owner's token only for "what's playing in the house", and don't link it to a personal account. Adults who aren't Plex admins see which devices are playing but not what other people watch.

## Storage

For a Synology or another NAS, try this order:

1. **SNMPv3, read-only.** Turn it on in the NAS settings. Home reads volumes, drives, temperature and status without any NAS sign-in.
2. **An admin account.** A DSM account that is not an admin can't read storage health, so Home shows the message "this account cannot read storage health". Use an admin account only if you accept the standing warning on the Test line. Home never restarts or shuts down the NAS.

Each NAS is its own entry with its own label.

## Other (MCP server)

For a service Home doesn't know, choose **Other (MCP server)**. Enter its address and, if it needs one, a token. Home sends the token as a header and never shows it again. A Proxmox preset is planned, but it isn't installed on the hub yet.

## Questions to try

- "Who's at the front door?"
- "Was a delivery dropped off today?"
- "What happened in the driveway overnight?"
- "Is the garage open?"
- "When did the back door last open?"
- "What's playing on Plex?"
- "How full is the NAS?"
- "Is a drive failing?"

Camera answers need Frigate's own features turned on, such as face recognition, descriptions or search. Test lists which ones Home found.

## See also

- [Fix a problem](fix-a-problem.md)
- [Coding keys](coding-keys.md)
