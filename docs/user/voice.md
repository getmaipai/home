---
title: Talking to Home
description: Use your voice with Home, allow the microphone, pick a voice, and fix voice problems.
---

You can talk to Home and hear it talk back.

## Allow the microphone

The first time you tap the microphone or start a voice conversation, your browser asks to use the microphone. Choose **Allow**. Setup does not ask.

**Safari asks every time unless you choose Allow.** In Safari, open **Safari**, **Settings**, **Websites**, **Microphone**, find your Home address (for example `localhost`), and choose **Allow**. Or open the **Safari** menu, **Settings for this site**, **Microphone**, and choose **Allow**. Home shows this tip once per visit when Safari is still on Ask. Closing and reopening a voice conversation within about 10 seconds reuses the microphone without asking again. After that the microphone turns off, and the browser's microphone light goes out.

If the browser says no, Home does not open the voice conversation and then close it. It shows a short help box instead. The box names your browser and tells you what to change, and it also covers the Mac's own switch in System Settings, **Privacy and Security**, **Microphone**. After you change it, press **Try again**. Home checks again when you come back to the page.

The help box has a different message for each problem:

- **Blocked.** The browser or the Mac has the microphone turned off for this site.
- **No microphone.** Plug one in, or pick another device.
- **In use.** Another app has the microphone. Close that app.
- **Not a secure address.** Browsers only allow the microphone on `localhost` or an `https` address. Open Home from one of those.

If you have more than one microphone, the **Voice** tab in Settings shows a **Microphone** choice. It is remembered on this device only. Voice capture works in Safari and Firefox as well as Chrome.

## Talk to Home

Tap the microphone next to the message box to dictate. Home turns your words into text and sends them when you stop talking. To have a back and forth, use the conversation button. It shows when speech listening and speaking are both installed. Talk over Home, or tap Stop, and it stops speaking and listens.

To hear one reply read aloud, tap **Listen** under it. To have every reply read aloud, open the chat menu at the top and choose **Read replies aloud**.

While Home reads a reply, a small player sits over the chat. You can pause it, step back or ahead one sentence, or jump to the reply before or after. Tap the speed number to read faster or slower. Home remembers your speed.

Turn on **Keep reading** to have later replies read one after another. The player waits for the next one until you tap Stop. If **Read replies aloud** is already on, Home reads new replies itself, so the **Keep reading** button is hidden.

## When people talk to each other

A robot that hears two people talking to each other, not to it, does not start a conversation on its own. It waits for a real pause. Call it by name and it answers right away. If you look at it after saying something that was not meant for it, it may stay quiet.

## Choose your voice

Open **Settings**, **Voice and robot**, then the **Voice** tab. Choose a voice in the **Voice for you** list and press **Test** to hear it. Press **Stop** to end the sample. Your pick is saved when you choose it. The first choice is **Default voice**, the voice built into the speaking engine Home uses now. Home always lists the voice it is speaking with.

If you saved a voice the current engine does not have (for example a name from the smaller engine), the page says so in one line, for example "Javert is not available with this engine, using the default voice." Home switches you to **Default voice** and speaks with it, so what you hear matches what the page shows.

An owner or admin can choose a voice for a child. A teen or adult chooses their own. If a voice service is not ready, the page says "Voices are still getting ready" (this takes a minute after setup) or "Home can't reach its voice service", with **Try again**.

## The voice itself

On a computer with 64 GB of memory or more, like the Mac Studio, Home speaks with **Chatterbox Turbo**. It was picked by ear. On smaller computers Home uses **Pocket TTS**, a smaller voice that runs on any machine. If Chatterbox cannot start, Home falls back to Pocket TTS.

The starter voices, like "Warm and calm", are made by **VoxCPM2**. Each one was designed from a short written description, such as "a woman in her forties, British English with a neutral accent, warm and calm". Five sound American and five sound British. Each voice was made many times, and only the cleanest take was kept: it had to sound free of background hiss and keep its accent when copied. That take was saved, and Home speaks with that saved sound every time, so it stays the same person from one reply to the next. No recording of a real person is behind them. **Standard** is VoxCPM2's own voice. Chatterbox Turbo stays available as a choice for voices your household makes from its own recordings.

## Natural speech sounds

An owner or admin can let spoken replies include a small human touch, like "hmm," or a laugh. Open **Settings**, **Stack**, then the **Maintain** tab, and find **Natural speech sounds**.

- **Off.** Replies are read exactly as written.
- **Light.** A rare "hmm," or laugh, at most once per reply. This is the default.
- **Natural.** A little more often, at most twice per reply.

These sounds only happen in spoken replies, never in the written chat, and never for children or teens. Home never adds one inside a number, a name, a step or a safety message. Chatterbox can make six sounds that were checked by ear: laugh, chuckle, cough, sigh, clear throat and gasp. Pocket TTS can only say "hmm," as a word.

## Something not working?

- **A help box when you start a conversation.** Why: the browser or the Mac blocks the microphone. Fix: follow the box for your browser. In Safari, open **Safari**, **Settings**, **Websites**, **Microphone** and choose **Allow**. In Chrome, click the icon left of the address, then **Site settings**, **Microphone**. On the Mac, open **System Settings**, **Privacy and Security**, **Microphone** and switch your browser on. Then press **Try again**.
- **Safari asks for the microphone every time.** Why: Safari's default for each site is Ask. Fix: **Safari**, **Settings**, **Websites**, **Microphone**, find your Home address, choose **Allow**. Or **Safari** menu, **Settings for this site**, **Microphone**, **Allow**.
- **The box says the address is not secure.** Why: browsers only allow the microphone on `localhost` or an `https` address. Fix: open Home from one of those.
- **The box says another app is using the microphone.** Why: another app has it. Fix: close that app, then press **Try again**.
- **The conversation button is missing.** Why: speech in or speech out is not installed yet. Fix: wait for the downloads to finish, or look in **Repairs**.
- **Home answers in text but does not speak.** Why: the voice service is not ready, or it fell back. Fix: wait a minute after a restart. Check **Repairs**. Tap **Listen** under the reply to try again.
- **"Getting ready, one moment".** Why: the AI is warming up after a start. Fix: wait. Send works again when it is ready.
- **Your voice is not picked up.** Why: the wrong microphone is chosen. Fix: open **Settings**, **Voice and robot**, **Voice** and choose the **Microphone**.
- **No laughs or sighs.** Why: **Natural speech sounds** is off, the voice is Pocket TTS, or you are a child or teen. Fix: an owner or admin sets it to **Light** or **Natural**. Only Chatterbox can make the sounds. Children and teens never hear them.

See also [Fix a problem](fix-a-problem.md).
