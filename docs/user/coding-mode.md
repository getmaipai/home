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

The list above the message box also shows a session that is waiting for you, with **Allow once** and **Deny** beside a command. A file change or a delete is answered on its card, where you can see it. Owners and admins see each computer with work running there, and can tap **Stop all** to end it.

## Before you say yes

The card shows what would change. For an edit you see the old text and the new text. For a delete you see how many files go, and which ones are not saved in git.

If Code cannot show the whole change, there is no allow button. Press **No, do this instead** and type what you want.

The buttons wake up a moment after the card appears. Look-alike and hidden characters in a command are marked. In Ask mode, commands that only read files run without a card.

## Use your voice

On the Code page, tap the microphone, say what you want, then send it. When the work ends, Home says how many files changed and how the tests went.

When one approval card is waiting, you can tap the microphone and say "approve" or "deny". Any other words stay in the message box. Typing "approve" does not answer a card. Home does not check whose voice it is, so anyone at your signed-in screen can answer, just as they could by clicking.

## Coding on another computer

An owner or admin decides who can use each paired computer. Open **Settings**, then **Computers**. Nobody has access until you give it.

1. Find the person and the computer, then tap **Give access**.
2. Pick **Look only** or **Chosen folders**.
3. Tap **Save**.

Whole machine access is turned off for now. The same page shows who is working now, has a **Stop all** button for each computer, and lists the commands people ran. The Code screen tells people that admins can see those commands.

The helper for the other computer is early. It runs on Mac and Linux, is not signed, and has not been tried on a freshly set up computer.

## If coding doesn't answer

Check the **Coding checklist** first. Any row that isn't **Ready** tells you what to do. If all rows say **Ready**, open the Status page to see if chat is running.
