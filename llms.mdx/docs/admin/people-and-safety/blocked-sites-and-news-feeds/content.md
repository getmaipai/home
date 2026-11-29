# Blocked-site lists and news feeds (/docs/admin/people-and-safety/blocked-sites-and-news-feeds)

This page is for owners and admins.

<Shot id="settings-search" />

## 🚫 Blocked-site lists [#-blocked-site-lists]

Web search checks every result against lists of sites that are blocked for the age group. Home downloads the lists from The Block List Project and refreshes them about monthly. It asks for the list index about daily. Neither request carries a name or device ID.

| List | Child | Teen | Adult |
|---|---|---|---|
| **Adult sites** | On, locked | On, locked | Off |
| **Gambling sites** | On | On | Off |
| **Scam sites** | On | On | Off |
| **Phishing sites** | On | On | Off |
| **Malware sites** | On | On | Off |
| **Drug sites** | On | Off | Off |

"Locked" means nobody can turn it off.

## ✍️ Change the lists for an age group [#️-change-the-lists-for-an-age-group]

1. Open **Settings**, then **Search and web**.
2. Find the **Blocked sites** card. It has a row for each kind of site and a column of boxes for **Kids**, **Teens** and **Adults**.
3. Tick a box to block that kind of site for the group, or clear it to allow it. Each tick saves on its own.

The adult sites boxes for Kids and Teens are ticked and greyed out.

## ✍️ Change a list for one person [#️-change-a-list-for-one-person]

1. Open **Settings**, then **Household and people**. On the **People** tab, choose **Users**.
2. Find **Blocked sites by person** and pick the **Person** (a child or a teen).
3. The left column shows the age group's defaults. Tick or untick a box in the person's column.
4. To undo a change, use the reset link beside the row.

Rows you cannot change are the age group's setting, or a block that always stays on. A teen's list shows only the lists, never what they searched.

## 🌐 Your own site rules [#-your-own-site-rules]

On the **Search and web** page, under **Show advanced settings** on the same card, you can add sites by hand, separated by commas, such as `example.com`:

- **Always block these sites** and **Allow these sites** apply to everyone.
- The same pair exists for child, teen and adult.

An allow entry shows a site even when a list has it. Use it sparingly for children.

## 📰 News feeds [#-news-feeds]

The News shelf on Home is on by default. Pick which feed lists each age group sees:

| Setting | Default |
|---|---|
| **News lists with child controls** | Kids' news |
| **News lists with teen controls** | Household news |
| **News lists with adult controls** | Household news |

To add your own, put the feed addresses in **Extra news feeds for** child, teen or adult. Each must start with `https://`.

Home polls feeds every 1800 seconds by default (900 is the minimum) and keeps 90 days of items. It reads only the feed file, never the articles. Each feed adds a row on the [privacy page](/docs/admin/look-after-it/privacy-audit).

## 🔧 When a list does not download [#-when-a-list-does-not-download]

Home shows a notice under **Settings**, **Backups, storage and updates**, **Maintenance**, **Repairs**. Check the computer has internet, then reopen Repairs. Search keeps working, using the lists it already has.

Planned, not in the app yet: importing your own blocklist files.
