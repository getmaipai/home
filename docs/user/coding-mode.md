---
title: Coding setup
description: Set up coding in Home and learn how it uses the chat model.
---

# Coding setup

Home uses the chat model for coding. Coding uses one more lane of that model. You don't need a second model or a switch. Chat and coding can run at the same time.

## What an admin sets up once

Open **Settings**, **Stack**, **Maintain**, then **Coding**. Find **Coding checklist**. Each row says **Ready**, **Needs setup**, or **Needs a step from you**. It also tells you what to do. People can use coding when every row says **Ready**.

### Turn on coding

Open **Settings**, **Stack**, **Maintain**, then **Coding**. Turn **Coding** on.

### Check the chat model

Coding needs the chat model installed. If a row asks, install it from the setup screen or the Stack page. On a Mac with 128 GB of memory, Qwen4 is the chat and coding model.

### Connect a coding app

Connect at least one coding app, or choose **Later** during setup. Make a personal key in **Settings**, **Chat and AI**, **Coding**. Then follow the steps shown for OpenCode, Claude Code, or Codex CLI. Home can't install an app on another computer.

## Ask for coding from a chat

Type what you want in a normal chat, for example "start a coding session to fix the thermostat test". A card shows where it will run and what it will do. Press Yes to start it. Typing yes does nothing.

The chat then shows the session's cards. You can answer questions, allow or deny a command, apply the changes and stop from there. The assistant can never press those buttons for you.

On the **Code** screen, after a reply, an adult may see a suggested next message in grey inside the empty message box. Press the right arrow key to use it, or tap it on a phone. It goes away when you start typing.

The list above the message box also shows a session that is waiting for you, with **Allow once** and **Deny** beside a command. A file change or a delete is answered on its card, where you can see it. Owners and admins see each computer with work running there, and can tap **Stop all** to end it.

## Before you say yes

The card shows what would change. For an edit you see the old text and the new text. For a delete you see how many files go, and which ones are not saved in git.

If Code cannot show the whole change, there is no allow button. Press **No, do this instead** and type what you want.

The buttons wake up a moment after the card appears. Look-alike and hidden characters in a command are marked. In Ask mode, commands that only read files run without a card.

## Let it work overnight

Start a new session, pick a folder or a repository, and set the mode to **Works alone**. Press **Allow**, then write what to do.

It runs with the local coder on this home. It edits files on its own branch and saves a commit each time the tests pass. It still asks before every command, and an unanswered question waits for you. It stops after three failed test runs in a row. It never pushes.

In the morning, open the session and pick **Unattended** in the side panel. The first line says how the run went. Under it are each test run and the commits.

## See the progress

The list button at the top opens **Progress**: the plan, what is done, what is left and the results. A dot on the button means something needs you. Type **/todo** to open it from the message box.

## Look at the files

Open a session and pick **Files** in the side panel. You can read files there but not change them.

- **All files** shows the whole folder. **Changed** shows only what the session changed.
- Type in **Filter files** to find a file by name or folder.
- Each file you open gets its own tab. **Close file** removes it.
- A markdown or HTML file opens as a page. Pick **Source** to see the text.
- **Copy** and **Download** take the text. Home removes passwords and keys first.
- **Ask about this file** adds the file's name to your message.
- Pictures and PDF files open as pictures and pages. An HTML file opens as a still page: its scripts and links do not work.
- When a folder is too big to list, type in **Filter files** to search all of it.

The line above a file shows where it is. If that is not the file you picked, Home says so.

**Commits**, under **Changes**, lists the last 50 commits on the session's branch. Open one to see what it changed. Nothing there can be edited.

## Go back to an earlier point

Press **Undo** beside a restore point, or **Undo to checkpoint** on a project's worktree. You see which files would change, then press **Go back**.

- What you have now is saved first, as "Before going back", so you can return to it.
- Stop the agent or wait for it first.
- Only the session's own copy changes, not the folder you made it from. On a paired computer, see below.

## What the agent reads from your project

If the session's folder has an `AGENTS.md` file at the top (or else `CLAUDE.md`), Home's own coding agent reads the start of it, up to 12,000 characters. It treats it as your project's notes: it can't change what needs your approval.

If the project has a test script and it fails after the agent's edits, the agent gets the output and tries again, twice at most.

## Use your voice

On the Code page, tap the microphone, say what you want, then send it. When the work ends, Home says how many files changed and how the tests went.

When one approval card is waiting, you can tap the microphone and say "approve" or "deny". Any other words stay in the message box. Typing "approve" does not answer a card. Home does not check whose voice it is, so anyone at your signed-in screen can answer, just as they could by clicking.

## Coding on another computer

An owner or admin decides who can use each paired computer. Open **Settings**, then **Computers**. Nobody has access until you give it.

1. Find the person and the computer, then tap **Give access**.
2. Pick **Look only** or **Chosen folders**.
3. Tap **Save**.

Whole machine access is turned off for now. The same page shows who is working now, has a **Stop all** button for each computer, and lists the commands people ran. The Code screen tells people that admins can see those commands.

In a folder that uses git, each message that changes files leaves a restore point. You also see the changed files and, if the project has tests, the result.

**Files** there shows the folder on that computer. You can search names, open a file, and download it. Passwords and keys that Home recognizes are hidden, and git's own records are never shown. The computer must be on, and its helper up to date.

**Undo** there changes your real folder. It puts back only what the session changed. A file you edited since stays as you left it. Both computer and helper must be on and up to date. **Look only** sessions have no restore points.

The helper for the other computer is early. It runs on Mac and Linux, is not signed, and has not been tried on a freshly set up computer.

## Ask for a helper

You can ask the local coder to hand part of its work to a helper. For example, say "have Codex write the tests for this." Home shows a card first. It names the helper, the folder, the account it uses and the whole note the helper will get. Nothing starts until you press **Yes**. This card shows every time.

Only adults can start a helper from Claude or Codex. Claude and Codex can start a local helper, but not each other. To do that yourself, start a new session and paste the note. When a helper finishes, its answer shows on its card. The agent reads it with your next message.

## If coding doesn't answer

Check the **Coding checklist** first. Any row that isn't **Ready** tells you what to do. If all rows say **Ready**, open the System health page to see if chat is running.

## Use your own ChatGPT account

An adult can connect their own account so Home can hand work to Codex. Open **Settings**, **Account**, **Agent accounts**, and tap **Connect** next to Codex. Open the link Home shows, sign in there, and type the code. The row says **Connected** when it is done. Home never asks for your password and never reads the login. Tap **Disconnect** to remove it. Work you send to Codex goes to OpenAI, outside your home.

To hand work to Claude Code, tap **Connect** next to Claude Code on the same page. Then follow the three steps in the box:

1. Tap **Open sign-in page** and sign in to Claude. If Claude emails you a 6-digit number, type it on Claude's page, not in Home.
2. Tap **Authorize** on Claude's page.
3. Claude shows a long code with a # in it. Copy it, paste it into Home, and tap **Finish sign-in**.

The row says **Connected** when it is done, and **Disconnect** removes the sign-in. Home passes the code to the Claude program and does not keep it. If the code is turned down, tap **Connect** and start again. Work you send to Claude Code goes to Anthropic, outside your home.

## Use an Anthropic API key

You can pay Anthropic for each use instead of using a Claude plan. Make a key in the Anthropic console. Open **Settings**, **Account**, **Agent accounts**, type the key under **Claude API**, and tap **Save key**. Home stores it locked and shows only its first letters. Tap **Remove key** to delete it. Claude API work runs on your home's computer, but your messages and project files go to Anthropic. The bottom of the chat sidebar shows **Claude API**, **Pay per use**, and how many tokens Home counted in the last 7 days. If the menu says Claude API is not turned on for you, ask the person who manages Home.

## See what was sent out

Open **Settings**, **Account**, **Agent usage**. **Sent to outside agents** lists your last 20 messages that left this home, with the time and size. It does not keep the words. Owners and admins also see a count per day under **Settings**, **Connections**, **Who is connected**, with no names.

## Pick Claude in a chat

If you manage Home, connecting Claude Code turns it on for you. The Claude API, and anyone who does not manage Home, needs it turned on first: **Settings**, **AI and media**, **Coding**, **Outside agents**. In a chat, open the menu left of the send button and pick **Claude** or **Claude API**. Each new chat starts on the local coder again.
