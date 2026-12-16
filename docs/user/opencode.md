---
title: Use OpenCode with Home
description: Point the OpenCode terminal tool at the coding model on your home computer, with your own key.
---

# Use OpenCode with Home

OpenCode can write and edit code using the coding model that runs on your home computer. Nothing leaves the house. This page takes about 5 minutes.

You need three things: Coding turned on by an admin, your own key, and OpenCode installed on the computer you code on. Home does not install OpenCode. Get it from [opencode.ai](https://opencode.ai).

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

## 3. Add the provider to OpenCode

Open `~/.config/opencode/opencode.json` and add this block. Replace the base URL with the one from step 2.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "maipai": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "MaiPai Home",
      "options": {
        "baseURL": "http://127.0.0.1:3000/code/v1",
        "apiKey": "{file:~/.config/maipai/code.key}"
      },
      "models": {
        "maipai-coder": {
          "name": "Home coding model",
          "tool_call": true,
          "limit": { "context": 131072, "output": 16384 }
        },
        "maipai-coder-boost": {
          "name": "Home coding model, Boost",
          "tool_call": true,
          "limit": { "context": 131072, "output": 16384 }
        },
        "maipai-coder-max": {
          "name": "Home coding model, Max",
          "tool_call": true,
          "limit": { "context": 131072, "output": 16384 }
        }
      }
    }
  },
  "model": "maipai/maipai-coder"
}
```

The `apiKey` line reads the key from the file, so the config holds no secret.

## Pick a level by the model name

The model name is the level. `maipai-coder` is Standard. `maipai-coder-boost` is Boost. `maipai-coder-max` is Max, the big model: Home switches to it for you, keeps it while you keep working, and gives it back after a few idle minutes.

```
opencode run -m maipai/maipai-coder-max "Fix the failing test"
```

Boost and Max need your account to hold them (an admin sets this in Settings). Without the grant, Home answers with a plain line and nothing runs. If someone else is using Max, Home says so; use `maipai-coder` or try again in a minute. Max uses the whole home computer, so other jobs such as pictures wait behind it.


## 4. Try it

In a project folder, run:

```
opencode run "say hello"
```

You'll know it worked when the model answers. The first answer can take a minute, because Home loads the coding model the first time someone asks.

## Continue a Code session on your computer

You can take work you started in the Code app and carry on in OpenCode.

1. In the Code app, open the menu on the session and choose **Continue on your computer**.
2. You get two files: the transcript (`.md`) and the changes that were committed (`.patch`). Work that was not committed is not included.
3. In your own copy of the project, run the `git apply` command at the top of the transcript.
4. Start OpenCode there, set up as above with your own key.

It is a copy. Nothing you do on your computer goes back to Home. Home removes the passwords and keys it recognizes. If a file cannot be included safely, the transcript names it.

## If it stops working

- **401 or "key not valid".** The key was copied wrong, expired or revoked. Make a new one in Settings, Coding.
- **403 "needs a secure address".** You used `http` away from the home computer. Switch to the `https` address.
- **503.** Coding is paused or the model is not ready. Ask an admin to open Settings, Coding and check **Stop all coding now** (it may be paused) and **What Coding needs** (a part may be missing).
- **Home stopped this request because it breaks a safety rule.** Home's safety filter refused a file the tool read. Ask OpenCode to skip that file.

Your key works only for Coding. If a key leaks, revoke it in the same screen. See [Coding keys](coding-keys.md) for the rest of the key controls.
