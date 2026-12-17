---
title: Move your files to another drive
description: See where MaiPai keeps your data, move a folder to a bigger drive, and what to do if a drive is unplugged.
---

# Move your files to another drive

You can move MaiPai's folders to a bigger or second drive from Settings.
MaiPai checks the move first, and keeps your old copy until you say otherwise.

## See where things are

1. Sign in as a parent.
2. Open **Settings**, then **Storage**.
3. Find **Where your data is kept**.

You'll see your drives with their free space, and each folder with its size.
On a Mac, plugged-in drives are listed even when they hold nothing of MaiPai's.
**Show all folders** adds the less common ones.

## Let MaiPai use an external drive on a Mac

macOS can block MaiPai from an external or network drive. **Check** then says
MaiPai is not allowed to use the folder. To allow it, on the Mac that runs
MaiPai:

1. Open **System Settings**, then **Privacy & Security**, then
   **Full Disk Access**.
2. Press **+**, press **Command-Shift-G**, and enter the program path from
   MaiPai's message.
3. Switch it on, then restart the Mac.
4. Go back to **Settings**, **Storage**, and press **Check** again.

Full Disk Access lets MaiPai's program read every file on that Mac, not only
the drive. The path points to the program that runs MaiPai, so an update can
change it. If the message comes back, add it again.

## Move a folder

The new drive needs room for the folder, plus a tenth more, plus 2 GB.

1. Under the folder list, pick the folder in **Folder to move**.
2. Type the full path of the new place in **New folder**.
3. Press **Check**. Nothing changes yet. If MaiPai says the move cannot
   start, the lines below say why.
4. Press **Move**, then confirm.

For logs, backups and folders MaiPai can rebuild or download again, MaiPai
keeps running while it moves them. Only what uses that folder pauses.

For the others, MaiPai stops, moves the folder and starts again. Give it a few
minutes, then reload the page. A big folder takes longer.

If MaiPai can download a folder's files again, you can choose that instead of
copying them.

On a brand new install, restart MaiPai once before your first move.

## The old copy

Your old copy stays on the old drive. Under the move form you'll see it, with
**Delete old copy** when MaiPai can safely remove it.

For people's files, cloned voices, projects and household records, the
**Delete old copy** button waits until a backup made after the move holds that
folder. Press **Back up now** on the **Backups** page, then come back.

Encryption keys never go in a backup, so MaiPai always keeps their old copy.
Save your backup key on the **Backups** page. Package data is not in backups
yet, so MaiPai keeps that old copy too.

## If a drive is unplugged

MaiPai never makes an empty folder in its place.

- If the drive holds your household records or keys, MaiPai shows a page
  saying it is waiting for the drive. Plug it back in and it starts again.
- If it holds something else, MaiPai keeps running and adds a warning under
  **Repairs**. What is kept on that drive will not work until you plug it in.

## If a move did not finish

If the power goes out during a move, MaiPai goes back to the old folder or
finishes the move when it starts. It adds a note under **Repairs**. Try the
move again from **Storage**.
