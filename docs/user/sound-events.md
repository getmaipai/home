---
title: Household sounds
description: Let a robot or hub device listen for a smoke alarm, glass breaking, a doorbell and a few other sounds, and tell the adults.
---

# Household sounds

A robot or a hub device can listen for a few sounds in your home and tell the adults when it hears one. It is off until an owner or admin turns it on. Nothing is recorded.

Needs MaiPai Home and the sound model on the Stack. A robot on its own does not do this.

## What it listens for

These start a notification: a smoke or carbon monoxide alarm, a siren, glass breaking, a doorbell, a knock, a dog barking, a baby crying and shouting. It also knows a cat, water running, an appliance beep and music or TV, but those never send a notification.

## Turn it on

You need to be an owner or admin.

1. Open **Settings**, then **Devices**, then pick a robot or hub device.
2. Set **Listen for household sounds** to **Continual**.
3. Check that **Allow household sounds to be heard** is on in the household settings. It is on by default. Turning it off stops every device at once.

You'll know it worked when the device shows the setting as Continual and a **Listening for sounds** tag appears on its card. The tag shows only while the device and the household switch are both on, and it goes away the moment either is turned off. It is a live sign. It never says what was heard. If the sound model is not installed, install it from the Engines page on the Stack, then try again.

## What happens when it hears something

Adults get a notification such as "Doorbell heard by Kitchen robot". Children, teens and guests never get it, and a device is never listened through while a child or guest is the one signed in.

## What a robot does when it hears something

A robot reacts to a heard sound without naming it: a gentle face or light, and a turn toward the sound. It says nothing about what the sound was, and nothing about it is kept.

## What it does not do

- It does not keep audio. Two seconds of sound wait in memory, are checked, and are dropped.
- It does not keep a list of what it heard. There is no history page. A sound is only a notification.
- A robot that hears a bark, a doorbell or a loud bang turns its head toward the sound for a moment, then looks back. It does this only while the setting above is on for that robot.
- It does not start anything on its own. A heard sound never runs a task or turns on a device.
- It is not a smoke detector. Keep your real alarms.

A recording of an alarm played near the microphone can set it off. The worst result is a notification to the adults, who can go and look.

## If it is not working

| What you see | What to do |
|---|---|
| The setting is on but nothing arrives | Check the household switch, and that the sound model is installed on the Engines page. |
| Too many notifications | The same sound only notifies once a minute (an alarm once every ten seconds). Move the device away from the TV. |
| The device is a phone or browser | These are not supported yet. Use a robot or hub device. |
