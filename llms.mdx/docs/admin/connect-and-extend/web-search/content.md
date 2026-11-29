# Set up web search (/docs/admin/connect-and-extend/web-search)

Home answers most questions from the model and its offline reference library. When a question needs fresh facts, Home can search the web. Adults can search the web right away, through DuckDuckGo, once Home's search service is ready. Teens and children search through your own SearXNG, so set that up for them.

<Shot id="settings-search" />

## 📚 Library or internet [#-library-or-internet]

Owners and admins open **Settings**, then **Search and web**, and pick **Search sources**:

| Choice | What Home does |
|---|---|
| **Library first** (default) | Checks the offline library, goes online only if it has no answer. |
| **Internet first** | Goes online even when the library has a match. |
| **Library only** | Turns off the live Wikipedia-style lookup. Web search stays on unless it is also set to Library only. |

**Encyclopedia lookups** and **Web searches** (advanced) can each follow the household choice or override it. Children and teens keep their protections in every mode.

## 🔍 Connect SearXNG [#-connect-searxng]

SearXNG is a search service you run yourself. Home asks it for results, so no search company sees who asked.

1. Run SearXNG on a computer in your home. Turn on its JSON output.
2. Open **Settings**, then **Search and web**.
3. Under **Web search**, type its address in **SearXNG address**, for example `http://192.0.2.20:8080`.
4. Press **Test**. Home says in plain words whether the address works. **Save** stays off until the text in the box has passed a Test.
5. Press **Save**.
6. Ask Home something recent in **Chat**. A sources list appears under the reply.

To stop using SearXNG, clear the address and press **Remove SearXNG**. Home asks first.

Until an address is set, teens and children use the Library only, and Home says "Web search isn't set up yet" when a search needs a source it does not have. The setup wizard can also take this address, on its **Turn on web search** screen. Library and Wikipedia lookups still work.

Home checks SearXNG every hour while it is healthy and every 15 minutes while it is not. A failing check appears under **Repairs**, with the step to take. Check the computer is on, the address is right and JSON output is enabled.

## 🦆 Other sources [#-other-sources]

| Source | Who gets it | How to enable |
|---|---|---|
| **DuckDuckGo** | Adults only | The Stack sets up the ddgs helper by itself. It is picked for you when SearXNG is not set up; otherwise switch on **DuckDuckGo** under the address box. |
| **Brave Search** | Adults only | An optional key, **Brave Search key (optional)**, an advanced setting. The words an adult searches go to Brave. The key is stored encrypted. |

While the helper is still being built or started, Home says "Web search is still being set up on this computer." If it cannot be built, Repairs shows the reason and a Try again button. A child's or teen's search never goes to Brave. It goes to DuckDuckGo only if an admin sets **DuckDuckGo for teens and children** (**Settings**, **Search and web**) to **Teens** or **Teens and children**. That setting is off by default: DuckDuckGo's own filter is not guaranteed, and the ddgs text search does not honor the strict safe-search request Home sends, so adult results may reach that age group. DuckDuckGo then runs beside SearXNG, never alone, never on a spoken turn, and never for a guest. The setting appears while the ddgs helper is set up, and stays visible (with a note that it has no effect) if it was on when the helper went away.

## 🛡️ Safe search [#️-safe-search]

| Setting | Behavior |
|---|---|
| **Safe search level** | Set per person under **Chat and AI**, **General**, **Search**. **Default** follows age: strict for a child, moderate for a teen, off for an adult. A child's is always strict. |
| **Web search with child controls** | On: strictest SafeSearch, adult sites blocked, links hidden. Off: offline library only. |
| **Web search with teen controls** | On: moderate or stricter. |
| **Page text check** | Cleans fetched page text before the assistant reads it. On for children and teens. |

For site lists, see [Blocked-site lists](/docs/admin/people-and-safety/blocked-sites-and-news-feeds). For exactly what leaves the house, see [Privacy audit](/docs/admin/look-after-it/privacy-audit). To use search from a phone away from home, see [Remote access](/docs/admin/connect-and-extend/remote-access).
