---
title: Use Pi with Home
description: Point the Pi terminal tool at the coding model on your home computer, with your own key.
---

# Use Pi with Home

Pi can write and edit code using the coding model that runs on your home computer. Nothing leaves the house. This page takes about 5 minutes.

You need three things: Coding turned on by an admin, your own key, and Pi installed on the computer you code on. Home does not install Pi. Get it from the [Pi coding agent project](https://github.com/badlogic/pi-mono).

## 1. Make your key

1. Open **Settings**, then **Stack**, then the **Maintain** tab, then **Coding**.
2. Choose **Create key**, name it after the computer it is for, and pick when it expires.
3. Copy the key now. Home shows it once.

Keep the key out of the config file. Save it in a file only you can read:

```
mkdir -p ~/.config/maipai
```

```
nano ~/.config/maipai/code.key
```

Paste the key, save, then run `chmod 600 ~/.config/maipai/code.key`.

## 2. Find the address

The address ends in `/code/v1`. Which start to use depends on where you are.

| Where you code | Base URL |
|---|---|
| On the home computer itself | `http://127.0.0.1:3000/code/v1` |
| Another computer at home | `https://home.example.com:3000/code/v1`, your Home address from Settings, Coding |
| Away from home | The same https address, over your household's Tailscale network. An admin must turn on away access first. |

Outside the home computer the address must start with `https`. If your computer asks you to trust the home certificate, say yes.

## 3. Add the provider to Pi

Open `~/.pi/agent/models.json` and add this block. Replace the base URL with the one from step 2.

```json
{
  "providers": {
    "maipai": {
      "baseUrl": "http://127.0.0.1:3000/code/v1",
      "apiKey": "$MAIPAI_KEY",
      "api": "openai-completions",
      "models": [
        { "id": "maipai-coder", "name": "Home coding model", "contextWindow": 131072, "maxTokens": 16384 },
        { "id": "maipai-coder-boost", "name": "Home coding model, Boost", "contextWindow": 131072, "maxTokens": 16384 },
        { "id": "maipai-coder-max", "name": "Home coding model, Max", "contextWindow": 131072, "maxTokens": 16384 }
      ]
    }
  }
}
```

The key stays out of the file. Before you start Pi, load it from the key file you made in step 1:

```
export MAIPAI_KEY="$(cat ~/.config/maipai/code.key)"
```

## Pick a level by the model name

The model name is the level. `maipai-coder` is Standard. `maipai-coder-boost` is Boost. `maipai-coder-max` is Max, the big model: Home switches to it for you, keeps it while you keep working, and gives it back after a few idle minutes.

```
pi --provider maipai --model maipai-coder-max -p "Fix the failing test"
```

Boost and Max need your account to hold them (an admin sets this in Settings). Without the grant, Home answers with a plain line and nothing runs. If someone else is using Max, Home says so; use `maipai-coder` or try again in a minute. Max uses the whole home computer, so other jobs such as pictures wait behind it.

## 4. Try it

In a project folder, run:

```
pi --provider maipai --model maipai-coder -p "say hello"
```

You'll know it worked when the model answers. The first answer can take a minute, because Home loads the coding model the first time someone asks.

## Continue a Code session on your computer

You can take work you started in the Code app and carry on in Pi.

1. In the Code app, open the menu on the session and choose **Continue on your computer**.
2. You get two files: the transcript (`.md`) and the changes that were committed (`.patch`). Work that was not committed is not included.
3. In your own copy of the project, run the `git apply` command at the top of the transcript.
4. Start Pi there, set up as above with your own key.

It is a copy. Nothing you do on your computer goes back to Home. Home removes the passwords and keys it recognizes. If a file cannot be included safely, the transcript names it.

## If it stops working

- **401 or "key not valid".** The key was copied wrong, expired or revoked. Make a new one in Settings, Coding.
- **403 "needs a secure address".** You used `http` away from the home computer. Switch to the `https` address.
- **503.** Coding is paused or the model is not ready. Ask an admin to open Settings, Coding and check **Stop all coding now** (it may be paused) and **What Coding needs** (a part may be missing).
- **Home stopped this request because it breaks a safety rule.** Home's safety filter refused a file the tool read. Ask Pi to skip that file.

Your key works only for Coding. If a key leaks, revoke it in the same screen. See [Coding keys](coding-keys.md) for the rest of the key controls.
