---
title: Let a robot control your house
description: Choose which lights, cameras and locks a robot may use, ask it by voice, and get an alert when a car arrives.
type: how-to
audience: user
---

A robot can turn on lights, look through cameras and lock doors for anyone who talks to it, the way a smart speaker does. It starts with nothing: an admin chooses each room or device the robot may use. This takes about five minutes.

## Before you start

- Connect Home Assistant. See [Control your house from Home](house.md).
- Cameras can come from Home Assistant, from Frigate, or both. See [Connect your services](integrations.md).
- You need to be an owner or admin.

## Choose what a robot may use

1. Open **Settings**, **Devices**, **Robots**, and choose the robot.
2. Open **Access** and find **Smart home**.
3. Next to **The whole house** or a room, choose **Can see** or **Can see and change**. Open a room to choose for one device. Each device shows its Home Assistant ID under its name, which helps when several share a name.
4. Cameras are listed in their room, and Frigate cameras under **Frigate cameras**. A camera can only be seen.

A lock, garage door or alarm never comes with its room. Choose it by name.

Until you choose something, the robot can do nothing in the house. Anyone who speaks to the robot can use what you choose, so pick only what you would let a guest use.

## Ask the robot

Say what you want in your own words: "turn off the ceiling light." Home Assistant works out which device your words mean, and Home checks that the robot may use it.

- **No room said:** the robot acts only in its own room. "Turn off the ceiling light" changes the ceiling light in the room the robot is in, never one in another room.
- **A room said:** "turn on the dining room lights" changes the lights in the dining room, wherever the robot is.
- **The robot does not know its room:** it asks "Which room am I in?" and remembers your answer. You can also ask "which room are you in?" or tell it "you're in the office."

After it changes one device, the robot says the device and the room, so you know which one it was. When two devices fit, it asks which one you mean.

To look outside, ask "is anyone in the driveway?" The robot checks every camera in that place that is on its list and tells you what is there. It names any camera that did not answer. A robot never names or describes a person it sees on a camera.

## Locks, garage doors and alarms

- **Lock or close:** the robot asks "Do you want me to lock the front door?" Say yes and it does.
- **Unlock, open or disarm:** off until an admin turns on **Unlock by voice** for that robot and sets a **Spoken unlock code** of four to eight digits. Say the code with your request: "unlock the front door, 4 7 1 2."

Home keeps the code scrambled and takes it out of what it heard before saving anything. After three wrong codes, the robot stops taking codes for five minutes. A robot that belongs to a child or a guest can never unlock anything.

## Get an alert when a car arrives

Any adult can ask in the MaiPai app, in chat: "tell me when a car pulls into the driveway" or "let me know when someone is in the back yard." Alerts need Frigate.

- You get one alert each time a car arrives or a person shows up. It does not repeat while the same one is still there, even when several cameras see it.
- The alert goes only to you, in the app. Add "and say it on my robot" to hear it once from your own robot.
- To see yours, ask "what camera alerts do I have?" To stop one, say "stop the driveway alert."

You cannot set up an alert by talking to a robot. Ask in the app.

## If something does not work

- **"I cannot do that by voice. Use the MaiPai app."** Unlock by voice is off for this robot, or it has no code. An admin can turn it on.
- **The robot says it cannot find a device.** Check that the device or its room is on the robot's lists.
- **The robot changed a device in the wrong room.** Ask "which room are you in?" and correct it if the answer is wrong.
- **"Is anyone in the driveway?" finds no camera.** Choose the camera for the robot under **Smart home**. A place matches a camera by its room or by its name.
- **"None of the cameras there answered."** Check the Home Assistant or Frigate connection, then ask again.

## See also

- [Control your house from Home](house.md)
- [Robots](robots.md)
