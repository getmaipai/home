---
title: Use the hosted browser
description: Watch the browser the engine runs for your assistants, take it over to sign in, and hand it back.
---

# Use the hosted browser

The hosted browser is a web browser that the engine runs in its own locked box. An assistant can use it to read a page that needs a sign-in or a click. You can watch it, take over, and hand it back.

## What you need

- You are signed in as an owner or admin, on your own screen (not a shared TV or a device).
- The hosted browser is switched on in the engine's settings. It is off until you turn it on.

## Watch it, take over, hand it back

1. Open **Browser** from the app menu. (**Settings**, **Stack**, **Monitor**, **Hosted browser** has a button that opens the same app.)
2. Select **Start a browser session**. The page shows **Connecting to the browser...**, then a search page. If the live picture stops, the page says why and offers **Reconnect**.
3. Select **Take over**. You can type an address in the box and select **Go**, click on the page, and type. You'll know it worked when **You are in control** shows.
4. When you are done, select **Give back to the agent**. An assistant cannot see the page while you hold it, so it cannot read a password you type.
5. Select the connection button (a shield with a name, such as **vpn-1** or **Direct**) to pick how the browser reaches the internet: **Automatic**, one of your VPN connections, or **Direct (no VPN)**. A dot shows whether the connection works. Before you start a session the choice applies to the next one. While a session is open, switching asks first, because it restarts the browser and closes the page.
6. Select the **x** on the tab when nobody needs the session. The box is removed.

If an assistant asks you to approve a step, the page shows what it wants to do with **Approve** and **Refuse**.

## What it can and cannot do

- It reaches the web only through the engine's relay, and through your network routes when you set them up.
- It cannot open files, home network addresses, or anything that is not a web page.
- Some sites do not let a program sign in. If a sign-in is refused, that site does not accept this browser.

## If it does not start

- **The hosted browser is switched off**: turn on **Allow hosted browser sessions** in the engine's settings.
- **Not enough free memory**: close something heavy, or wait for a picture or video job to finish.
- **The engine is not answering**: check that the engine is running, then try again.
