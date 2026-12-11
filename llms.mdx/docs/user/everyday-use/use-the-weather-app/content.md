# Weather (/docs/user/everyday-use/use-the-weather-app)

Home can tell you the weather two ways. Ask in chat, or open the **Weather** app.

## Ask in chat [#ask-in-chat]

Type "what's the weather" or "will it rain in Seattle tomorrow". Home answers with a small weather card and a few words. If you do not name a place, Home uses your default place. If it has no place at all, it tells you what is missing and what to do. It does not guess.

## Open the Weather app [#open-the-weather-app]

Open **Weather** from the apps list, from the search box in the header, or from your favorites. The page shows a large **Weather** title and settings gear above one big weather card with an animated sky, today's high and low, and an hourly strip.

Above the card is a place picker. The choices, in order:

1. **Current location.** Your device tells Home where you are, only after you allow it in your browser. Home rounds the spot to about 1 km before it asks for the forecast (about 10 km for a child). It uses the spot for that one request and never stores it.
2. **Your home**, shown as the place name and "(home)". This is the household's home place.
3. **Your own saved places.**

Weather never shows an empty page. It says why, and gives you the next step:

- **No place chosen.** The page says "Choose a place" and offers **Add a place** and **Use my location**. **Add a place** opens the Weather settings. **Use my location** asks your browser for where you are. If the browser says no, the page tells you how to allow it. In Safari, choose **Safari**, **Settings**, **Websites**, **Location**, set this site to **Allow**, then press the button again.
- **Weather is not reachable.** Home could not reach Open-Meteo. Check that this computer is online, then press **Try again**.
- **Weather is slow to answer.** The weather service did not reply in time. Press **Try again** in a moment.

If you have saved places but no home and no location, Home shows your first saved place. You do not need to share your location to see the weather.

## Choose your places and units [#choose-your-places-and-units]

Press the **Settings** gear on the Weather page. It opens the Weather settings.

- **Weather places.** Add the cities you care about. Press **Add a place**, type a town, and pick it from the list. Each result shows the town and its state or region on one line. Use the arrow keys and Enter, or tap a result. Remove one to unlist it.
- **Weather default place.** The place Home uses when you do not name one. **Current location** is the first choice.
- **Temperature unit.** Degrees Fahrenheit or Celsius. It applies to chat answers and the app. The default is Fahrenheit.

Each person has their own list and unit. A child sees their own list. In an Incognito chat, nothing about the place is saved.

## Set the household's home place [#set-the-households-home-place]

The first time an owner or admin opens Home, it asks where home is. Press **Use my location** to let the browser tell Home (this works on `localhost` or an `https` address), or type a city. Home looks it up in a list that is built in, so no outside service learns your city at this step. It asks you to confirm, like "Chicago, Illinois?", and then saves it. A teen or child sees "Ask a grown-up to set the home location". A city and state works. ZIP codes do not work yet.

You can change the home place later in **Settings**, **Household and people**, **General**, under **Home location**.

## What leaves your house [#what-leaves-your-house]

Weather asks one outside service, Open-Meteo, a free public weather service. It gets the place name or the rounded spot, and your home's internet address. It does not get your name or anything you said. Once an hour Home also asks for the weather at your home place so the card is ready. See [What Home looks up for you](/docs/user/privacy-and-safety/what-stays-in-the-house).

## Something not working? [#something-not-working]

| What you see | Why | What to do |
|---|---|---|
| "Ask a grown-up to set the home location" | The household has no home place yet | An owner or admin sets it on the Home page |
| **Use my location** says location is blocked | The browser blocked location, or the address is not `localhost` or `https` | In Safari, choose **Safari**, **Settings**, **Websites**, **Location**, set this site to **Allow**. Or add a place instead |
| "Choose a place" | You have no places and no home | Press **Add a place**, search for your town, and pick it |
| "Weather is not reachable" | Home cannot reach Open-Meteo, or the internet is down | Check the internet, then press **Try again** |
| Chat says it has no place | You named none and have no default | Name a place, or set a default place in the Weather settings |
| Wrong unit | The unit is per person | Change **Temperature unit** in the Weather settings |
| A city is not found | Home looks up cities in a built-in list. ZIP codes do not work yet | Type the city and state |

## Ask a robot about the weather [#ask-a-robot-about-the-weather]

A robot does not know who is talking, so it answers with the household's home place, never one person's saved place. Anyone can ask a robot, a child too, and a child gets the same forecast with the spot rounded to about 10 km. If the robot says it does not know where you are, an owner or admin sets the home place in **Settings**, **Household and people**, **General**.
