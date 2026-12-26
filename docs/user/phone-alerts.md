---
title: Get an alert on your phone when MaiPai is closed
description: Turn on a short alert that reaches your phone when MaiPai has something for you.
type: how-to
audience: user
---

You can get a short alert on your phone when MaiPai has something waiting for you and the app is not open. A coding session that needs you, finishes or stops with a problem is included. This page shows how to turn alerts on, choose what they say, and what to check if nothing arrives.

Only adults can use this. If your account is a child or teen account, the switch does not appear.

## Before you start

You need three things:

- You are signed in to MaiPai on the phone or tablet that should get the alerts.
- The phone can reach your hub. At home that means your home network. Away from home it means the away address. See [Reach Home away from home](settings.md#reach-home-away-from-home).
- The phone trusts your household certificate. This is the small file that lets your phone know the hub is really yours. If your phone asks whether to trust it, say yes.

On an iPhone or iPad, add MaiPai to the Home Screen first. Apple only sends alerts to apps added this way, and it needs iOS 16.4 or later. In Safari, tap the Share button, then **Add to Home Screen**. Then open MaiPai from the new icon and do the steps below inside that app.

## Turn on alerts

1. Open **Settings**, then **Notifications**.
2. Find **Alert me when MaiPai is closed**.
3. Turn the switch on.
4. When your phone asks to allow notifications, choose **Allow**.

The switch stays on when it worked. You set it up once for each phone or tablet, so repeat the steps on any other device you want to hear from.

## What you will get

For most things, your phone shows a note that says "Something is waiting for you." Tap it and MaiPai opens your Activity page, where the details are.

Coding sessions get their own alerts. Your phone shows a short line, and tapping it opens that session:

- "Needs your answer" when the session asks you a question.
- "Asks before it goes on" when it waits for your yes.
- "Wants you to look at the changes" when it asks for a review.
- "Finished its work" when it is done.
- "Stopped with a problem" when it ran into trouble. This also covers an unattended run that stopped after repeated failing tests. You get one alert for each stop, never two.

An alert never shows code, a file name, a command or anything you typed.

If you already have MaiPai open on a screen, you will not get an alert, because you can see what is new.

## Choose what coding alerts say

Two more switches sit right under **Alert me when MaiPai is closed**. They appear only if Coding is turned on for you.

- **Coding sessions** turns coding alerts on or off. It starts on. Turn it off if you want the plain "Something is waiting" alert only, with no coding lines.
- **Show session names** puts the session's name on your lock screen. It starts off, so the alert says "A coding session" and nobody who sees your phone learns what you are working on. Turn it on if you want to tell your sessions apart at a glance.

You can change both any time. They affect only your own alerts.

## What leaves your home

Your hub sends an empty wake-up request to the push service run by your phone's maker, such as Apple or Google. It has no words in it, no names and no link. The words on the alert are fixed text built on your phone, and the details stay on your hub until you open Activity. Nothing else about your family goes out. For the full list of connections, see [Privacy](privacy.md).

## Turn alerts off

1. Open **Settings**, then **Notifications**.
2. Turn off **Alert me when MaiPai is closed**.

Do this on each device that you no longer want alerts on. Your hub forgets that device right away.

## If no alert arrives

- Check that the switch is still on, on the device that should get the alert.
- On an iPhone or iPad, make sure you turned it on from the app on the Home Screen, not from Safari.
- Open your phone's settings and check that notifications are allowed for MaiPai. If you chose Don't Allow earlier, change it there, then turn the switch off and on again.
- Make sure the phone can reach your hub, and that it trusts your household certificate.
- If a message under the switch says push alerts are not available from this Home server, ask an owner or admin to check the push setup.
- Close MaiPai fully. The alert is skipped while a MaiPai page is open for you.

Still stuck? See [Fix a problem](fix-a-problem.md).
