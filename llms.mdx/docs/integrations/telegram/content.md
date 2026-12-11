# Telegram (/docs/integrations/telegram)

{/* Generated from integrations.json by scripts/gen-integrations.ts. Edit the data, not this file. */}

<IntegrationHero
  name={"Telegram"}
  category={"Messaging"}
  before={"Alerts on your "}
  hl={"phone"}
  after={", your way."}
  lead={"Each person links their own Telegram chat and picks which alerts they want. Notices arrive in that person's language."}
  status={"Shipped"}
  guideHref={"/docs/admin/connect-and-extend/notifications-and-telegram"}
  icon={"<path d=\"M22 3L11 14\"/><path d=\"M22 3l-7 19-4-8-8-4z\"/>"}
  items={["Send alerts to Telegram, such as a failing backup, an update or a new repair","Each person links their own chat and picks which alerts to get","Notices arrive in the language of the person who gets them"]}
/>

## What it does [#what-it-does]

- Send alerts to Telegram, such as a failing backup, an update or a new repair.
- Each person links their own chat and picks which alerts to get.
- Notices arrive in the language of the person who gets them.
- Reminder and alarm notices can go to Telegram when the person turns them on.

## What you need [#what-you-need]

- **Account:** A Telegram account for each person who wants alerts.
- **Token or key:** One bot token from Telegram's BotFather for the whole household, and each person's chat id.
- **Who switches it on:** An owner or admin adds the bot token once under Settings, Apps and devices, Integrations. Each person then turns on their own alerts under Settings, Notifications.

## What it sends out [#what-it-sends-out]

This one leaves your home network.

- **Where to:** Telegram (api.telegram.org).
- **What:** The notification text and your linked chat id. Reminder and alarm labels and times go too when you turn those on. Telegram does not encrypt them. Nothing else anyone said or asked is sent.
- **When:** Only when an alert you chose fires.

Every outside connection is listed on the [Privacy page](/docs/user/privacy-and-safety/what-never-leaves). An admin can see the live list in the [privacy audit](/docs/admin/look-after-it/privacy-audit).

## Status [#status]

<Status kind="Shipped" /> Works today. Every Telegram switch starts off.

## Docs [#docs]

<DocCards items={[
  { title: "Notifications and Telegram", text: "Step by step.", href: "/docs/admin/connect-and-extend/notifications-and-telegram" },
  { title: "See your notifications", text: "Step by step.", href: "/docs/user/everyday-use/see-your-notifications" },
]} />

## More integrations [#more-integrations]

<IntegrationCards slugs={["musicbrainz","cover-art-archive","wikimedia"]} />
