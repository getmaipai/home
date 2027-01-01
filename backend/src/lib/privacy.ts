// The "what leaves the house" table (getmaipai/.github/CLAUDE.md >
// Privacy architecture). MaiPai's whole promise is that nothing leaves
// your house, and the standard makes that checkable rather than a claim:
// every outbound connection is listed with when it happens, what it
// carries, and who receives it, in language a busy parent can read.
//
// Two sources, one table. A package declares its own connections in its
// manifest's `data_sources[]`, which is already PrivacyRow-shaped, so
// those are read straight off the manifests rather than restated here
// (org standard 4: one definition, one place). The hub's own downloads
// are not declared anywhere else, so they are declared here once, and
// each one takes its destination from the URL the downloader actually
// uses rather than a second copy of the host name that could drift.
import { KIWIX_BINARIES } from "@/lib/kiwixCatalog";
import { KIWIX_CATALOG_URL } from "@/lib/referenceLibrary";
import { WAKEWORD_ALL_ASSETS } from "@/lib/wakewordAssets";
import { VISION_ALL_ASSETS, VISION_FOCAL_CROP } from "@/lib/visionAssets";
import { ROBOT_ASSETS } from "@/lib/robotAssets";
import { SILERO_VAD_ASSET } from "@/lib/sttAssets";
import { voiceCatalogUrl } from "@/lib/voiceCatalog";
import { listPackageIds, loadManifestOnly } from "@/lib/plugins";
import { LIST_INDEX_URL, LIST_SOURCE_HOST } from "@/lib/blocklists/listIndex";
import { neededListIds } from "@/lib/blocklists/listSync";
import { telegramConfigured } from "@/lib/telegramChannel";
import { closedPushEnabled } from "@/lib/closedBrowserPush";
import { serverAddress } from "@/lib/barkChannel";
import { HOSTED_SEARCH_HOST, hostedSearchKey } from "@/lib/hostedSearch";
import { ACOUSTID_HOST, acoustIdKey, identifyMode, shazamEnabled } from "@/lib/music/identify";
import { webSourcesPicked } from "@/lib/retrieval/webSources";
import { DDGS_DESTINATION_HOST } from "@/lib/retrieval/ddgsSource";
import { db } from "@/db";
import { gitConnections, priceWatches } from "@/db/schema";
import { isNull } from "drizzle-orm";
import { ddgsConfigured } from "@/lib/retrieval/ddgsConfig";
import { NEWS_FULL_TEXT_PREFETCH_KEY } from "@/settings/newsKeys";
import { shelfEnabled } from "@/lib/shelf/shelfPolicy";
import { shelfAdminHosts } from "@/lib/shelf/shelfFeeds";
import { podcastFeedHosts } from "@/lib/media/podcasts";
import type { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import type { PrivacyConnection } from "@/wire";
import { getHouseholdSettingValue } from "@/lib/settings";
import { INTERNET_PROBE_ENABLED_KEY, INTERNET_PROBE_DNS_NAME_KEY, INTERNET_PROBE_TCP_ADDRESS_KEY, INTERNET_PROBE_TCP_PORT_KEY } from "@/settings/coreKeys";
import { isRemoteStackSelected, isStackConfigured } from "@/lib/stackEngine";
import { hasBotReleaseAssets } from "@/lib/botRelease";
import { listInstances } from "@/lib/connectors/instances";
import { accountPrivacyRows } from "@/lib/accounts/privacyRows";

/** The git hosts someone in the household has an active connection to (GitHub, and each Gitea server an adult connected), or null when there are none.
 * "No host, no row": a revoked, expired or failing connection reaches nothing, so it adds nothing. */
function gitHostsConnected(): string | null {
  const now = Date.now();
  const hosts = db.select().from(gitConnections).all()
    .filter((c) => c.status === "active" && !c.revokedAt && c.tokenEncrypted && (!c.expiresAt || Date.parse(c.expiresAt) > now))
    .map((c) => c.host);
  return hostsOf(hosts.map((h) => `https://${h}`));
}

function ddgsPicked(): boolean {
  return webSourcesPicked().includes("ddgs");
}

function blockListsInUse(): boolean {
  try {
    return neededListIds(new Date()).length > 0;
  } catch {
    return false;
  }
}

/** The host a URL actually reaches, so a row can never name a different
 * service from the one the code connects to. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

/** The distinct hosts a set of pinned URLs reaches, as one readable
 * string, or null when there are none. Null drops the row: a catalog
 * with nothing downloadable pinned in it (every entry `implemented:
 * false`, say) would otherwise render a row with a blank destination
 * and a blank "who gets it", which reads worse than no row at all
 * because it looks like something is being withheld. Found in a code
 * review, 2026-09-05. */
function hostsOf(urls: string[]): string | null {
  const hosts = [...new Set(urls.map(hostOf))].filter((h) => h.length > 0);
  return hosts.length > 0 ? hosts.join(", ") : null;
}

/** What a plain file download tells the other end. Every hub connection
 * below carries exactly this and nothing else, which is the single most
 * important sentence on the whole page, so it is written once. */
const DOWNLOAD_CARRIES =
  "the name of the file being downloaded, and your home's internet address. Nothing anyone in the house said, asked, or saved.";

const THIRD_PARTY_RETENTION = "we do not know and cannot control it; see that service's own policy";

/** The hub's own outbound connections. Every one but the update check
 * below is a download the household asked for by turning something on
 * or pressing a button; there is no analytics and no connection MaiPai
 * makes to anything of ours (the org's zero-phone-home rule). The
 * update check (step 10) is the one periodic, not household-triggered
 * call, and it reaches GitHub's own public release API for this
 * open-source project - never a MaiPai-operated server. */
export function platformConnections(): PrivacyConnection[] {
  // Catalog entries marked `implemented: false` are recorded decisions
  // with no pinned download at all; nothing can fetch them, so nothing
  // about them belongs in a table of connections that really happen.
  const listsInUse = blockListsInUse();
  const wakewordHosts = hostsOf(WAKEWORD_ALL_ASSETS.map((a) => a.url));
  const visionHosts = hostsOf(VISION_ALL_ASSETS.map((a) => a.url));
  const focalCropHost = hostsOf([VISION_FOCAL_CROP.url]);
  const robotAssetHosts = hostsOf(ROBOT_ASSETS.map((asset) => asset.source_url));
  const botReleaseHosts = hasBotReleaseAssets() ? "github.com, objects.githubusercontent.com" : null;
  const voiceHost = hostsOf([voiceCatalogUrl()]);
  const sttHosts = hostsOf([SILERO_VAD_ASSET.url]);
  const watching = db.select({ id: priceWatches.id }).from(priceWatches).where(isNull(priceWatches.deletedAt)).all().length > 0;
  const internetProbeOn = getHouseholdSettingValue(INTERNET_PROBE_ENABLED_KEY) !== false;
  const internetProbeDns = String(getHouseholdSettingValue(INTERNET_PROBE_DNS_NAME_KEY) ?? "example.com");
  const internetProbeAddress = String(getHouseholdSettingValue(INTERNET_PROBE_TCP_ADDRESS_KEY) ?? "1.1.1.1");
  const internetProbePort = Number(getHouseholdSettingValue(INTERNET_PROBE_TCP_PORT_KEY) ?? 443);
  // Coding's pieces are owned and installed by the selected Stack. Until
  // the household has a Stack with the coding feature available, these
  // install and inbound rows do not describe a connection it can make.
  const codingVisible = getHouseholdSettingValue("coding.enabled") === true || isStackConfigured();
  const gitHosts = gitHostsConnected();

  const rows: (PrivacyConnection | null)[] = [
    !isRemoteStackSelected() ? {
      id: "platform:setup-model-host",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "Hugging Face or the mirror chosen in Stack settings",
      when: "during setup Checks and when you try those checks again, while Home checks the pinned model download host",
      what: "one empty TCP connection to check whether the model host answers. It sends no request or credentials, and nothing anyone in the house said or saved.",
      who: "the pinned model host",
      optIn: true,
      retention: THIRD_PARTY_RETENTION,
      direction: "outbound",
    } : null,
    row("platform:wake-word-models", wakewordHosts, {
      when: "once, when someone turns on listening for a wake word",
      what: DOWNLOAD_CARRIES,
    }),
    row("platform:face-vision-models", visionHosts, {
      when: "once, when someone starts face enrollment in the browser",
      what: DOWNLOAD_CARRIES,
    }),
    row("platform:focal-crop-model", focalCropHost, {
      when: "once, the first time News shows an image after this feature is added",
      what: DOWNLOAD_CARRIES,
    }),
    row("platform:robot-assets", robotAssetHosts, {
      when: "once, when MaiPai prepares the pinned models a paired robot uses",
      what: "the file name of each pinned robot model being downloaded, and your home's internet address. Nothing anyone in the house said, asked, or saved.",
    }),
    row("platform:bot-release", botReleaseHosts, {
      when: "when you add your first StackChan",
      what: "the robot app and signed StackChan firmware images from GitHub, and your home's internet address. Nothing anyone in the house said, asked, or saved.",
    }),
    row("platform:voice-list", voiceHost, {
      when: "when an adult opens the list of voices to pick one",
      what: "a request for the list of available voices, and your home's internet address. No recording, and no voice of anyone in the house.",
    }),
    // Home fetches the small Silero model only for local utterance
    // endpointing; transcription model downloads belong to the Stack.
    row("platform:stt-models", sttHosts, {
      when: "the first time someone uses streaming speech input, when Home downloads its small voice-activity model to cut speech into sentences; speech recognition runs on the Stack",
      what: DOWNLOAD_CARRIES,
    }),
    // Off by default (2026-11-28): the row exists only once an admin switched Civitai on.
    row("platform:civitai-styles", getHouseholdSettingValue("generation.styles.civitai") === true ? "civitai.com" : null, {
      when: "when an admin searches Civitai for a style or installs one, and only while Civitai is switched on in Settings, AI and media, Pictures and styles",
      what: "the search an admin typed or the style requested, and your home's internet address. Nothing anyone in the house said, asked, or saved.",
    }),
    row("platform:coding-model-download", codingVisible ? "Hugging Face or the mirror chosen in Stack settings" : null, {
      when: "once, when an admin installs the coding model and its Splash draft",
      what: "the file request and your home's internet address. Nothing anyone in the house said, asked, or saved.",
    }),
    row("platform:music-model-download", codingVisible ? "Hugging Face or the mirror chosen in Stack settings" : null, {
      when: "once per model, when an admin installs a song or sound model (and a stem splitter or sung-word checker)",
      what: DOWNLOAD_CARRIES,
    }),
    row("platform:coding-engine-download", codingVisible ? "github.com" : null, {
      when: "once, when an admin installs the Splash coding engine",
      what: DOWNLOAD_CARRIES,
    }),
    // A person's own git host (CODE-PR-02): every call below carries that person's access token and names only the repository, never anything anyone said.
    row("git-host:token-check", gitHosts, {
      when: "once, when an adult connects a git host",
      what: "one read of the account the access token belongs to. It carries the token, which proves who is asking, and your home's internet address. Nothing anyone in the house said, asked, or saved.",
    }),
    row("git-host:push", gitHosts, {
      when: "when an adult confirms Push on a coding session",
      what: "the session's branch and its files, after Home checks them for secrets, with the adult's access token and your home's internet address. Nothing anyone in the house said or asked.",
    }),
    row("git-host:pull-request", gitHosts, {
      when: "when an adult confirms Open pull request on a coding session",
      what: "the owner and repository name, the branch names, and the title and description the adult wrote, with their access token. Nothing else anyone in the house said or saved.",
    }),
    row("git-host:checks", gitHosts, {
      when: "when Home reads the state and the checks of a pull request an adult opened from a coding session, from the host that holds the pull request",
      what: "the owner and repository name, the commit and the pull request number, with the adult's access token. It reads the checks and the pull request state and sends nothing else. Nothing anyone in the house said, asked, or saved.",
    }),
    // Home Assistant's own-LAN sensor stream gets its row below only when
    // the household has configured the existing URL and token. Telegram
    // genuinely reaches a third party, and only appears once an adult has
    // actually set up the bot -
    // an unconfigured household reaches nothing, and the table should say
    // so by omission, the same "no host, no row" rule every row above
    // already follows.
    row("platform:price-watch", watching ? "the sites of the pages adults asked Home to watch" : null, {
      when: "every six hours, for each price an adult asked Home to watch",
      what: "a request for that one page, and your home's internet address. Nothing anyone in the house said or saved goes with it.",
    }),
    row("platform:telegram", telegramConfigured() ? "api.telegram.org" : null, {
      when: "when a notification you or your household chose to send to Telegram fires",
      what: "The rendered notification text and your linked Telegram chat id. Reminder and alarm labels and times are sent to Telegram when you turn those notifications on. Telegram does not encrypt them. An adult who turns on Send my note to Telegram also sends their morning note, which can include names and subjects from their mail and calendar, with links, addresses and phone numbers removed. If Answer messages sent to the bot is on, Home also checks Telegram all the time for messages, and sends the answer to a linked adult back to them. Nothing else anyone in the house said or asked is sent.",
    }),
    closedPushEnabled() ? {
      id: "platform:closed-browser-push", source: "MaiPai Home", sourceKind: "platform" as const,
      destination: "The browser push service for each adult's opted-in device (Google, Mozilla, Apple or Microsoft)",
      when: "when a notification is waiting for an adult who opted in on that device, while no Home page for them is open",
      what: "an empty push request with a short lifetime. It contains no title, message, name, notification id or link; Home's service worker shows a fixed line and opens Activity.",
      who: "the browser maker's push service, used only as an opt-in relay",
      optIn: true, retention: THIRD_PARTY_RETENTION, direction: "outbound" as const,
    } : null,
    serverAddress() ? {
      id: "platform:bark", source: "MaiPai Home", sourceKind: "platform", destination: new URL(serverAddress()).host,
      when: "when you turn on a Bark notification",
      what: "An encrypted notification containing its title, message and delivery level. Home sends only ciphertext and its initialization vector to your configured self-hosted Bark server.",
      who: "your configured Bark server; Apple delivers it to your device",
      optIn: true, retention: THIRD_PARTY_RETENTION, direction: "outbound",
    } : null,
    // HL-07: place search on OpenStreetMap, listed only while the household switched it on.
    getHouseholdSettingValue("household.places.enabled") === true ? {
      id: "platform:places-osm", source: "MaiPai Home", sourceKind: "platform" as const,
      destination: "OpenStreetMap (nominatim.openstreetmap.org and overpass-api.de)",
      when: "when a teen or an adult asks Home to find a place or what is near a place, and only while Place search on OpenStreetMap is on in Settings. Never for a child.",
      what: "the place name or kind of place that was asked about, and your home's internet address. Nothing anyone in the house said or saved goes with it, and Home never sends your saved home location.",
      who: "OpenStreetMap (nominatim.openstreetmap.org and overpass-api.de)",
      optIn: true,
      retention: "unknown, see the provider's own policy",
      direction: "outbound" as const,
    } : null,
    // HL-05: SearXNG is the default web search, and it is a relay: it sends the words on to the public engines it is set up
    // to use. Listed whenever SearXNG is a picked source, so "stays on your SearXNG" is never claimed for what leaves the house.
    webSourcesPicked().includes("searxng") ? {
      id: "platform:searxng-search", source: "MaiPai Home", sourceKind: "platform" as const,
      destination: "The public search engines your SearXNG is set to use",
      when: "when someone in the house asks something that needs a web search, or while Look up things people mention is on and the small model identifies a published work or product in chat. A child's or teen's search is checked first and uses safe search.",
      what: "the words searched. For a background mention lookup, only the title or product name and its kind are sent, never the sentence. SearXNG sends words on to the public search engines it is set to use, from its own internet address, with no name, cookie or device ID. Nothing else anyone in the house said or saved goes with it.",
      who: "the search engines your SearXNG is set to use",
      optIn: true,
      retention: "Home keeps nothing from the search but the answer. The engines follow their own policies.",
      direction: "outbound" as const,
    } : null,
    // THIN-4H: only once an adult has added a hosted search key; with none
    // set, search stays on the household's own SearXNG and nothing is listed.
    // SEARCH-DDGS-01: only while the ddgs sidecar is set up on this computer and DuckDuckGo is picked.
    row("platform:ddgs-search", ddgsConfigured() && ddgsPicked() ? DDGS_DESTINATION_HOST : null, {
      when: "when an adult asks something that needs a web search, or while Look up things people mention is on and the small model identifies a published work or product in chat, and only while DuckDuckGo is picked under Settings, AI and media, Search and web sources. Never for a child, teen or guest.",
      what: "the words searched, and your home's internet address, sent by a small search service running on this computer. For a background mention lookup, only the title or product name and its kind are sent, never the sentence. Nothing else anyone in the house said or saved.",
    }),
    webSourcesPicked().length > 0 ? {
      id: "platform:talent-research", source: "MaiPai Home", sourceKind: "platform" as const,
      destination: "Your adult web search service and the public search engines it uses",
      when: "At most once a day for each real-person synth, after an adult creates it or asks to refresh its history; no more than 20 research runs in a local day",
      what: "The public figure's name, with interview or speech transcript added on its first run, and up to nine public article pages on the first run or three later. Nothing anyone in the house said or saved, and no household name.",
      who: "Your enabled adult web search source and the public engines it uses",
      optIn: true,
      retention: "Home keeps the dated facts, views, style phrases and their source addresses in the synth's local memory. The search service and engines follow their own policies.",
      direction: "outbound" as const,
    } : null,
    {
      id: "platform:typed-search-sources", source: "MaiPai Home", sourceKind: "platform" as const,
      destination: "Wikidata, Wikipedia, MusicBrainz and the Library of Congress",
      when: "when an allowed person asks Home to look up a screen title, music or a book, or while Look up things people mention is on and the small model identifies a published work or product in chat, while the matching live source is available in Search sources",
      what: "the title or product name and kind for a background mention lookup, or the words being looked up for a direct search, plus your home's internet address. No sentence, household name, account or cookie.",
      who: "Wikidata, Wikipedia, MusicBrainz or the Library of Congress, depending on the kind of search",
      optIn: true,
      retention: "A background mention lookup is kept with its sources, encrypted for the person who mentioned it. A direct search result stays in the current answer. Each service follows its own policy.",
      direction: "outbound" as const,
    },
    // KS-05: the news shelf. Bundled feed lists get their own rows from their
    // package manifests' data_sources; this row covers feeds an adult typed in
    // under Settings, News shelf. Listed only while the shelf is on and at least
    // one such feed exists.
    row("platform:news-shelf-feeds", shelfAdminHosts().join(", ") || null, {
      when: "automatically, about every 30 minutes at most, only while nobody is using MaiPai, and only for the news feed addresses an adult added under Settings, AI and media, News. Turn the shelf off there to stop it.",
      what: "a request for each feed file, plus your home's internet address. No name, device ID or cookie goes with it. Home reads only the feed file and never opens the articles. Nothing anyone in the house said, asked, or saved.",
    }),
    // MEDIA-PODCASTS-01 (media design section 14): the shows an admin follows in Podcasts. Each feed host gets a conditional request from
    // the same poller; a copy saved on the hub is fetched from the show's own server. Listening to an unsaved episode is the person's own
    // device talking to the show's server, not Home, so it is not a Home connection and says so in the Podcasts help.
    row("platform:podcast-feeds", podcastFeedHosts().join(", ") || null, {
      when: "automatically, about every hour at most (a show's own pace can be slower), only while nobody is using MaiPai, for each show an admin follows in Podcasts. Remove the show to stop it. Home fetches the show's picture when it reads a new show. Pressing Save downloads an episode. Keep rules also download episodes automatically after each poll or a rule change. For a show with ad skipping On, the Stack on this home computer also reads the feed on its own schedule (30 minutes to a day, your choice) and downloads the newest episodes to find the ads; the same hosts, with no name or device ID. Turn ad skipping Off for the show and none of that happens.",
      what: "a request for the show's feed file that asks only for what changed since last time (a plain conditional request). Feed, episode and picture hosts, including CDNs and redirect hosts, receive the requested address and your home's internet address. No name, device ID or cookie goes with it. No chat or listening history is sent.",
    }),
    // PODCAST-PORT-01: the directory search behind Find shows, listed only while the household switch is on.
    row("platform:podcast-directory", getHouseholdSettingValue("podcasts.directory.enabled") === true ? "itunes.apple.com, rss.marketingtools.apple.com" : null, {
      when: "only when an allowed person searches or opens the top list in Podcasts, at most about one request every three seconds across the home. Nothing runs in the background.",
      what: "the words that were searched, or a request for the top list, plus your home's internet address. Nothing anyone in the house said or saved goes with it: no name, device ID, cookie or listening history. A child never searches, and a teen's search words are checked for household names first.",
    }),
    // RADIO-02: the station directory behind the Radio tab, listed only while the household switch is on.
    row("platform:radio-directory", getHouseholdSettingValue("radio.directory.enabled") === true ? "de1.api.radio-browser.info, nl1.api.radio-browser.info, at1.api.radio-browser.info" : null, {
      when: "only when an adult or teen browses or searches stations in Radio, at most about one request every three seconds across the home. Nothing runs in the background.",
      what: "the words, country or genre that were searched, or a request for popular stations, plus your home's internet address. Nothing anyone in the house said or saved goes with it: no name, device ID, cookie or listening history. A child never browses; a parent saves stations for them.",
    }),
    // WEATHER-PORT-05: optional active alerts for the current US weather coordinates.
    row("platform:weather-alerts", getHouseholdSettingValue("weather.alerts") === true ? "api.weather.gov" : null, {
      when: "only when Show weather alerts is on and someone opens weather for a US place; at most once every five minutes across the home. Nothing runs in the background.",
      what: "coordinates rounded to about 1 km for adults and teens, or about 10 km for a child, plus your home's internet address. No name, device ID, cookie or question is sent.",
    }),
    row("platform:news-full-text-prefetch", shelfEnabled() && getHouseholdSettingValue(NEWS_FULL_TEXT_PREFETCH_KEY) === true ? "the publishers of followed channels and the top stories in Today" : null, {
      when: "only when Load News stories ahead of time is on and nobody is using MaiPai. Each item is tried once, at most one every 30 seconds for each site and 150 pages per site in 24 hours; story pictures follow the same pace. Home follows robots rules and pauses on the first block.",
      what: "a request for that story page and the site's robots rules, plus your home's internet address. Nothing anyone in the house said or saved is sent: no name, question, follow list, cookie or reading history. Background requests never ask the Internet Archive.",
    }),
    // MEDIA-DETAIL-03: the single song lookup behind the player's Lyrics button, listed only while the
    // household has not turned it off. docs/THIRD-PARTY-SERVICES.md records its budget.
    row("platform:music-lyrics-lookup", getHouseholdSettingValue("music.lyrics_online") !== false ? "lrclib.net" : null, {
      when: "only when someone opens Lyrics on a song that has no words yet, never for a song made at home, never for a child, once per song, at most one request a second. Turn it off under Music settings.",
      what: "the song's title, artist, album and length, plus your home's internet address. Nothing anyone in the house said or saved is sent: no name, account, cookie or listening history.",
    }),
    // LYRIC-REF-01: the lyric style references behind the song writer, listed only while the household has switched them on.
    // docs/THIRD-PARTY-SERVICES.md MEDIA-DETAIL-04 records its budget.
    row("platform:music-lyric-references", getHouseholdSettingValue("music.lyric_references_online") === true ? "musicbrainz.org, lrclib.net" : null, {
      when: "only when a song's words are written for a style that has a reference set, never for a child, at most three artist searches and twelve song lookups a week per style, at most one request a second. Off unless you turn it on under Music settings.",
      what: "the name of a well-known artist (to find a few of their songs) and a song's title and artist, plus your home's internet address. Nothing anyone in the house said or saved is sent: no name, idea, lyrics or listening history. The looked-up words are never kept; only style numbers are.",
    }),
    row("platform:music-song-facts", getHouseholdSettingValue("music.artist_wikimedia") !== false ? "musicbrainz.org, wikidata.org, en.wikipedia.org" : null, {
      when: "in the background after MusicBrainz matches a song, at about one recording per second; never when a song plays. Turn off Show facts and photos from Wikimedia in Music settings to stop new lookups.",
      what: "MusicBrainz gets the matched recording's public id. Wikidata and Wikipedia get only linked public ids and the page title, plus your home's internet address. Nothing anyone in the house said or saved is sent: no song title, listening history, name, account or cookie.",
    }),
    // MUSIC-ID-01: song naming. Listed only while the household setting is not Off and an AcoustID key is saved; with no key nothing is sent.
    row("platform:music-identify", identifyOnlineActive() ? ACOUSTID_HOST : null, {
      when: "only when someone asks Home to name a song it heard, only after your own library had no match, and only while Name songs online is On (or Ask each time and the person said yes). At most one request a minute for each device and three a second across the home. Nothing runs in the background.",
      what: "an audio fingerprint and the clip length, plus your home's internet address, never audio. The recording itself is never stored or sent. Nothing anyone in the house said or saved goes with it: no name, device ID, cookie or listening history.",
    }),
    row("platform:music-identify-shazam", identifyMode() !== "off" && shazamEnabled() ? "amp.shazam.com" : null, {
      when: "only when someone asks Home to name a song it heard and Name songs online is On (or Ask each time and the person said yes), unless Shazam song naming is turned off in Music settings. Nothing runs in the background.",
      what: "a small sound signature and the clip length, never audio, plus your home's internet address. Nothing anyone in the house said or saved is sent: no name, device ID, cookie or listening history.",
    }),
    row("platform:hosted-search", hostedSearchKey() ? HOSTED_SEARCH_HOST : null, {
      when: "when an adult asks something that needs a web search, or while Look up things people mention is on and the small model identifies a published work or product in chat, and only while a Brave Search key is saved under Household, Integrations. Never for a child or teen.",
      what: "the words searched, and your home's internet address. For a background mention lookup, only the title or product name and its kind are sent, never the sentence.",
    }),
    {
      id: "platform:answer-images",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "the sites hosting pictures selected for an answer",
      when: "when a picture is selected for a written answer",
      what: "Home fetches the picture file from its host. The request does not include your name, what you asked, cookies, or the page you came from. Wikipedia and Wikidata receive the name of the person or thing shown. Nothing anyone in the house said or saved is sent.",
      who: "the picture's hosting site; Wikipedia and Wikidata for encyclopedia pictures",
      optIn: true,
      retention: THIRD_PARTY_RETENTION,
      direction: "outbound",
    },
    // Step 10: the one periodic (not household-triggered) outbound call
    // this hub makes on its own, per this file's own header - checking
    // for a new MaiPai Home release, listed here in the same commit that
    // added it (org standard: "adding an outbound endpoint updates the
    // privacy page, no exceptions"). GitHub's public API, never a
    // MaiPai-operated server.
    row("platform:update-check", "api.github.com", {
      when: "automatically, at most once a day",
      what: "a request for this project's latest release information, and, only when a MaiPai robot is paired, a second request for MaiPai Bot's latest release information, plus your home's internet address. When an update is waiting, the Updates page also asks for that release's notes (and, for a build labeled by commit, whether the release is newer than your build). No name or device ID goes with any of these. Nothing anyone in the house said, asked, or saved.",
    }),
    // MINOR-SEARCH-01e-4: the blocked-site lists. Listed only while a list is in use (a home with no child, teen
    // or adult list on reaches nothing and the table says so by omission). Two public static files, no MaiPai server.
    row("platform:block-list-index", listsInUse ? hostOf(LIST_INDEX_URL) : null, {
      when: "automatically, about once a day, while a child, teen or adult blocked-site list is turned on under Household, Search",
      what: "a request for the small signed file that names the current blocked-site lists, plus your home's internet address. No name or device ID goes with it. Nothing anyone in the house said, asked, or saved.",
    }),
    row("platform:block-lists", listsInUse ? LIST_SOURCE_HOST : null, {
      when: "when the signed index names a newer copy of a blocked-site list your household uses, about once a month",
      what: "a request for the public list file, plus your home's internet address. No name or device ID goes with it. Nothing anyone in the house said, asked, or saved.",
    }),
    row("platform:internet-probe", `DNS resolver (${internetProbeDns}) and ${internetProbeAddress}:${internetProbePort}`, {
      when: internetProbeOn ? "automatically, once a minute; turn it off under Household, General" : "not while the internet check is turned off under Household, General",
      what: "one DNS name lookup and an empty TCP connection that sends no data, only your home's internet address. Nothing anyone in the house said or saved is sent.",
    }),
    // KIWIX-SIDECAR-01's own gap: kiwix-serve itself sends nothing (it
    // only listens on this computer), but installing it in the first
    // place downloads a real program from Kiwix, missed when that item
    // landed - found while REFERENCE-LIBRARY-01 was adding the row
    // below right next to it.
    row("platform:kiwix-tools", hostsOf(KIWIX_BINARIES.map((b) => b.archive.url)), {
      when: "once, when the hub sets up the program that serves your offline reference books",
      what: DOWNLOAD_CARRIES,
    }),
    // REFERENCE-LIBRARY-01: exact wording from docs/plans/
    // knowledge-sources-2026-09-24.md's own Privacy paragraph.
    // A review found the first draft's destination named only the
    // catalog lookup host - the real ZIM bytes come from a second host
    // (the load balancer verified live, 2026-09-24: lb.download.kiwix.org,
    // docs/dev.md), which then hands off to whichever regional mirror it
    // picks, a third host that genuinely can't be named in advance. Both
    // hosts this repo has actually seen a real connection to are listed
    // structurally now, not left to prose alone.
    row("platform:reference-library", hostsOf([KIWIX_CATALOG_URL, "https://lb.download.kiwix.org/"]), {
      when: "when an adult installs or updates one of your household's offline reference books",
      what: "the file name of the book being downloaded, and your home's internet address, sent to Kiwix and to a third-party download mirror Kiwix picks for you. Nothing anyone in the house said, asked, or saved.",
    }),
  ];
  const homeAssistantUrl = getHouseholdSettingValue("home.base_url");
  if (isStackConfigured() && !isRemoteStackSelected()) {
    rows.push({ id: "youtube:saved-copy", source: "MaiPai Home", sourceKind: "platform", destination: "YouTube through your local AI engine", when: "when an adult pastes a video link to save it", what: "The video link, a quality ceiling and whether a person asked just now. Nothing anyone in the house said, no names, settings or cookies.", who: "YouTube, through the AI engine on this device", optIn: true, retention: "Home keeps the video file for the follower and the source status until they remove it; the AI engine releases its temporary job folder after Home copies the file.", direction: "outbound" } as PrivacyConnection);
    rows.push({ id: "youtube:follow-check", source: "MaiPai Home", sourceKind: "platform", destination: "YouTube through your local AI engine", when: "at the interval set on a followed channel, no sooner than once an hour", what: "The channel link, then the link of each new video to save. Nothing anyone in the house said, no names, settings or cookies.", who: "YouTube, through the AI engine on this device", optIn: true, retention: "Home keeps saved copies and source status for each follower; the AI engine releases temporary output folders after each check.", direction: "outbound" } as PrivacyConnection);
  }
  const homeAssistantToken = getHouseholdSettingValue("home.access_token");
  if (typeof homeAssistantUrl === "string" && homeAssistantUrl && typeof homeAssistantToken === "string" && homeAssistantToken) {
    rows.push({
      id: "platform:home-assistant-events",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own Home Assistant on your LAN",
      when: "while Home Assistant is configured: sensor updates, when someone asks Home to find or control a device, and when an adult schedules a light or scene",
      what: "When someone asks a robot for a device by a name Home cannot place, Home sends Home Assistant one short sentence with that name so it can match a device, and Home does not log the sentence. Home receives state changes for mapped devices and reads their state again after reconnecting. Coarse home or away from your own Home Assistant is a soft cue, read only for your own place line using the entity you linked in your own settings. Home does not read another person's tracker for your turn. When a person you allowed asks to turn on a light, run a scene, or lock a door, Home sends that one command to Home Assistant and reads the device back to check it worked. Home Assistant is told the command and nothing about who asked. When an adult schedules a light or scene, Home makes one automation in Home Assistant with the same generic text, so Home Assistant holds the command and the time it runs and nothing about who asked; an automation Home made is named only maipai_ plus a random code. This stays on your LAN; no sensor state is sent to a third party, and neither is any command.",
      who: "your household's own Home Assistant instance",
      optIn: true,
      retention: "Home keeps only the current alarm state and its local history. Home Assistant keeps whatever its own history records for the commands it receives, and keeps an automation Home made until the schedule is deleted in Home, when Home removes it. Home's own log of a command holds the kind of device and the result, never a device name or who asked.",
      direction: "outbound",
    });
  }
  // AGENT-SVC-01: one row while the household has an enabled Uptime Kuma instance; the read-only uptime tool is the only caller.
  if (listInstances("uptime_kuma").length > 0) {
    rows.push({
      id: "platform:uptime-kuma",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own Uptime Kuma on your LAN",
      when: "when an adult asks whether your services are up",
      what: "Home reads the public status page of each Uptime Kuma you added: the monitor names, whether each is up and its uptime over the last day. Nothing leaves your home network and Home never phones home about it. Uptime Kuma is told nothing about who asked.",
      who: "your household's own Uptime Kuma instances",
      optIn: true,
      retention: "Home keeps nothing from the page after the answer. Home's own log of a check holds the kind of check and the result, never a service name or which Uptime Kuma.",
      direction: "outbound",
    });
  }
  if (listInstances("paperless").length > 0) {
    rows.push({
      id: "platform:paperless",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own Paperless on your LAN",
      when: "when an adult asks to search household documents or read one document",
      what: "Home searches Paperless or reads the document asked for. Nothing leaves your home network. Paperless is told nothing about who asked.",
      who: "your household's own Paperless instance",
      optIn: true,
      retention: "Home keeps nothing from the response after the answer.",
      direction: "outbound",
    });
  }
  if (listInstances("mealie").length > 0) {
    rows.push({
      id: "platform:mealie",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own Mealie on your LAN",
      when: "when an adult asks for the meal plan or a recipe search",
      what: "Home reads this week's meal plan or searches household recipes. Nothing leaves your home network. Mealie is told nothing about who asked.",
      who: "your household's own Mealie instance",
      optIn: true,
      retention: "Home keeps nothing from the response after the answer.",
      direction: "outbound",
    });
  }
  // ACCT-UI-02: one row per provider with a live linked mail/calendar
  // account, built in lib/accounts/privacyRows.ts so this file stays the
  // single list and the account code owns its own wording.
  rows.push(...accountPrivacyRows());
  return rows.filter((r): r is PrivacyConnection => r !== null);
}

/** MUSIC-ID-01: whether a song lookup can leave the house now: the setting is not Off and a key is saved. */
function identifyOnlineActive(): boolean { return identifyMode() !== "off" && acoustIdKey() !== null; }

/** One hub row, or null when there is no host to name. `who` is always
 * the same as `destination` for the hub's own downloads: there is no
 * middleman, the connection goes straight from the house to that host. */
function row(
  id: string,
  host: string | null,
  fields: { when: string; what: string },
): PrivacyConnection | null {
  if (!host) return null;
  return {
    id,
    source: "MaiPai Home",
    sourceKind: "platform",
    destination: host,
    when: fields.when,
    what: fields.what,
    who: host,
    // The hub's own downloads have no per-connection opt-in toggle to
    // point at; `when` says exactly what triggers each one, and the page
    // only renders the opt-in line for package rows, where the manifest
    // really declares it.
    optIn: true,
    retention: THIRD_PARTY_RETENTION,
    direction: "outbound",
  };
}

/** Every bundled package, loaded once. A code review (2026-09-05) found
 * the connections and the never-connects list each walking and Zod-
 * validating every manifest and recipe separately, so one page view read
 * and parsed all twelve files twice. */
function loadedManifests(): PackageManifest[] {
  return listPackageIds()
    .sort()
    // loadManifestOnly, not loadPackage: a Tier 1 or module package has no recipe.json, and
    // loadPackage would drop it, so its data_sources rows (NPR, the news shelf's feed lists)
    // never reached this page.
    .map((id) => loadManifestOnly(id))
    .filter((r): r is { ok: true; value: PackageManifest } => r.ok)
    .map((r) => r.value);
}

/** Every bundled package's declared connections, read from the manifests
 * themselves. A package with an empty `data_sources[]` contributes
 * nothing, which is the honest answer for one that never leaves the
 * house. */
export function pluginConnections(manifests = loadedManifests()): PrivacyConnection[] {
  const rows: PrivacyConnection[] = [];
  for (const manifest of manifests) {
    for (const source of manifest.data_sources ?? []) {
      rows.push({
        id: `${manifest.id}:${source.id}`,
        source: manifest.display,
        sourceKind: "plugin",
        destination: source.destination,
        when: source.when,
        what: source.attribution ? `${source.what} Credit: ${source.attribution}` : source.what,
        who: source.who,
        optIn: source.opt_in,
        retention: source.retention,
        direction: "outbound",
      });
    }
  }
  return rows;
}

/** The packages that reach nothing outside the house at all, by name.
 * The page says so out loud: a table with packages missing from it reads
 * like an omission unless the missing ones are accounted for.
 *
 * "Declares no data sources" is NOT enough to earn a place here, because
 * `data_sources` is optional in the manifest schema: a package that
 * reaches the network and simply forgot to declare where would be listed
 * to the family as connecting to nothing at all, which is an affirmative
 * false claim and worse than leaving it out. A package qualifies only if
 * it also holds no `net:` permission, so it is structurally incapable of
 * reaching anything. Anything that declares neither way is left off both
 * lists rather than vouched for. Found in a code review, 2026-09-05. */
export function offlinePluginNames(manifests = loadedManifests()): string[] {
  return manifests
    .filter(
      (m) =>
        (m.data_sources ?? []).length === 0 && !(m.permissions ?? []).some((p) => p.startsWith("net:")),
    )
    .map((m) => m.display);
}

/** The whole table: the hub's own connections first, then each
 * package's. */
// Session C step 8 (session-c-brain-and-voice.md): "listed on the
// privacy page as inbound only." Every row elsewhere in this file is
// OUTBOUND - the hub reaching a third party - so `PrivacyConnection`'s
// own fields (`destination`, `who` - a host the hub connects TO) don't
// literally fit a connection running the other direction: nothing
// leaves the house here, something reaches IN. Deliberately still a row
// on this same table rather than a separate page or mechanism, since
// "can anything reach into my house, and how" is exactly the question
// this page exists to answer honestly - `destination`/`who` are
// repurposed to describe the CALLER, not a host the hub reaches out to,
// with the reversal spelled out in `what` so nobody reads it as an
// outbound row by mistake.
function inboundConnections(): PrivacyConnection[] {
  return [
    {
      id: "platform:robot-hub-endpoints",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own network only - nothing leaves the house for this row",
      when: "when a paired robot asks Home for the addresses it can use to reconnect",
      what: "the reverse of every other row here: Home gives that paired robot the hub's LAN addresses and, only when 'Allow robot access over the tailnet' is on, its manually joined tailnet addresses. Each address includes this hub's stable instance id so the robot can reject another hub. No address is sent to a third party.",
      who: "the paired robot device session",
      optIn: true,
      retention: "the robot may cache these addresses to reconnect; Home keeps no separate request record",
      direction: "inbound",
    },
    {
      id: "platform:robot-people",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own network only - nothing leaves the house for this row",
      when: "when a paired robot asks Home which people it may recognise, and its face-print list is refreshed",
      what:
        "Home gives that paired robot, for each person with a saved face print, an anonymous person id, whether they are an adult, teen or child, whether the robot may keep listening for a follow-up after it answers them, and that person's own camera watch level (off, presence or identify). No names, no birthdates and no one without a saved face print. No outside service is used.",
      who: "the paired robot device session",
      optIn: false,
      retention: "the robot keeps the latest list in memory and replaces it on every refresh; Home keeps no separate request record",
      direction: "inbound",
    },
    {
      id: "platform:robot-live-view",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own network only - nothing leaves the house for this row",
      when: "only while an admin, or an adult an admin named, has a robot's live view open",
      what:
        "the robot's camera pictures (about five a second) go from the robot to Home and on to that one adult's open page. Nothing is recorded or saved, and no outside service is used. It stays off until an admin turns on 'Allow robot live view', a child or teen can never watch, the robot's eyes show a cyan look the whole time, and it closes by itself when the page closes or after 10 minutes.",
      who: "the paired robot, and the one adult watching",
      optIn: true,
      retention: "none: each picture is held in memory only while it is shown",
      direction: "inbound",
    },
    {
      id: "platform:robot-self-tests",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own network only - nothing leaves the house for this row",
      when: "when an admin tests a reported part of a paired robot",
      what: "Robot tests: an admin can ask a paired robot to say a fixed line, show its faces, move its head, light up or listen for 3 seconds. Only a pass or fail line comes back: never audio, words heard or pictures.",
      who: "the paired robot and the admin who started the test",
      optIn: true,
      retention: "the result is held in memory for up to 10 minutes and is never written to the database",
      direction: "outbound",
    },
    {
      id: "platform:inbound-api",
      source: "MaiPai Home",
      sourceKind: "platform",
      destination: "your own network only - nothing leaves the house for this row",
      when: "only if an adult generates an API token in Settings and gives it to another app or device",
      what:
        "the reverse of every other row here: an app or device you configured (Home Assistant's own Assist pipeline, a script, a voice satellite) can send text or audio to the hub over your LAN and get a reply back, using the OpenAI-compatible chat API or the Wyoming voice-satellite protocol. Nothing is reachable without a token an adult generated and handed out; revoking it in Settings ends access immediately.",
      who: "whichever app or device holds the token an adult generated",
      optIn: true,
      retention: "no separate record kept beyond the normal conversation history any chat turn already creates",
      direction: "inbound",
    },
    ...(getHouseholdSettingValue("coding.enabled") === true || isStackConfigured() ? [{
      id: "platform:inbound-coding-gateway",
      source: "MaiPai Home",
      sourceKind: "platform" as const,
      destination: "your own network only - nothing leaves the house for this row",
      when: "when an app or device uses a personal Coding key an admin gave to that person",
      what: "the reverse of every other row here: the app or device sends prompts and code to Home over your home network, or over your tailnet when 'away' is on, and gets replies back. An admin can revoke the key. Nothing is sent outward.",
      who: "the app or device holding that person's key",
      optIn: true,
      retention: "the normal conversation history, if Home saves it under your household settings",
      direction: "inbound" as const,
    }] : []),
  ];
}

export function privacyConnections(manifests = loadedManifests()): PrivacyConnection[] {
  const where = getHouseholdSettingValue("engines.stack.where");
  const homeTailnet = getHouseholdSettingValue("network.tailnet_access") === true;
  const allowTailnet = getHouseholdSettingValue("engines.stack.remote.allow_tailnet") === true;
  const remoteRows: PrivacyConnection[] = where === "another_computer" ? [
    {
      id: "platform:engine-computer", source: "MaiPai Home", sourceKind: "platform",
      destination: "Your engine computer",
      when: "Whenever someone chats, asks about a picture, makes a picture or talks to MaiPai",
      what: "The words, pictures and voice for that one request. Chat is paused when it cannot be reached.",
      who: "Only your engine computer, over an encrypted link on your home network. Nothing goes to the internet.",
      optIn: true, retention: "The engine computer's local processing and any history Home saves under your household settings", direction: "outbound",
    },
    ...(allowTailnet ? [{
      id: "platform:engine-computer-away", source: "MaiPai Home", sourceKind: "platform" as const,
      destination: "Your engine computer, when you are away",
      when: "Same moments, only while this computer is away from home",
      what: "The same words, pictures and voice. Chat is paused when it cannot be reached.",
      who: "Only your engine computer, through your own Tailscale network. It crosses the internet inside Tailscale's encrypted link; MaiPai runs none of it.",
      optIn: true, retention: "The engine computer's local processing and any history Home saves under your household settings", direction: "outbound" as const,
    }] : []),
  ] : [];
  const homeTailnetRows: PrivacyConnection[] = homeTailnet ? [{
    id: "platform:home-tailnet", source: "MaiPai Home", sourceKind: "platform",
    destination: "Tailscale and Let's Encrypt", when: "When an owner turns on away access and when Home renews its certificate",
    what: "This computer's Tailscale machine name is sent to Tailscale and appears in public certificate logs. Conversations and other Home data do not leave the house.",
    who: "Tailscale and the public certificate log operators", optIn: true,
    retention: "Certificate transparency records are public and permanent; Tailscale handles device names and addresses under its own policy.", direction: "outbound",
  }] : [];
  // CANARY-01: the health check that asks the chat to look something up. Traffic nobody asked for, so it is listed, limited and switchable.
  const healthSearchRows: PrivacyConnection[] = getHouseholdSettingValue("health.keep_warm") !== false ? [{
    id: "platform:health-search-check", source: "MaiPai Home", sourceKind: "platform",
    destination: "Your web search service, the one set in Settings, AI and media, Search and web",
    when: "At most 3 times a day, never while someone is talking to the AI, and never again for a day after the search service refuses it",
    what: "One fixed, general question about whether a public website is down. It carries no name, no account and nothing from your household, and nothing is saved.",
    who: "The search service you chose, as any search would", optIn: true,
    retention: "Nothing is kept by Home. Turn off Keep the AI warm (Settings, AI and media, AI and models) to stop it.", direction: "outbound",
  }] : [];
  return [...platformConnections(), ...inboundConnections(), ...remoteRows, ...homeTailnetRows, ...healthSearchRows, ...pluginConnections(manifests)];
}

/** Both halves of the page from one pass over the packages. */
export function privacyPageData(): { connections: PrivacyConnection[]; offlinePlugins: string[] } {
  const manifests = loadedManifests();
  return {
    connections: privacyConnections(manifests),
    offlinePlugins: offlinePluginNames(manifests),
  };
}
