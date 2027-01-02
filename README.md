# Suvai Map

A map of small, homely, clean and low-cost eateries in Tamil Nadu (home kitchens, messes, idli shops,
roadside stalls) where people can get their everyday breakfast, lunch and dinner without cooking at home.
Places come from a YouTube playlist of food reviews and from YouTube channels that you follow, or are added by hand on the review desk.

- **Map** (`/`): search and filter by city, meal, type of place, price of a meal, monthly plan, veg or non-veg, and reviewer.
  The YouTube channels behind the map are credited with links below the list of places.
- **Journey** (`/journey`): say where you go and when, and see the places on the map that you pass at breakfast, lunch and dinner time. See below.
- **Review desk** (`/desk`): set the playlist, follow YouTube channels, review new videos, add places by hand, place pins, and switch automatic posting on or off.
- **Automatic posting**: with a Gemini key, add a video to the playlist and the rest happens by itself: it is watched, its details
  are filled in, the location is looked up, and it goes on the map. See below for what waits on the desk instead.
- **Auto-fill**: the same details fill in the desk's form for the videos that wait.
  Without one, the town, phone, address, hours, meals and type are guessed from the title and description.
- **Maps**: Google Maps with a `GOOGLE_MAPS_API_KEY` (shop-name search and clickable shops on the desk), OpenStreetMap without.

## Install on the home server

Needs Docker and Git, signed in to GitHub. Use a separate folder that you don't edit by hand.

```
git clone -b live https://github.com/ananthkumarva-stack/suvai-map.git
cd suvai-map
```

- Windows: `powershell -ExecutionPolicy Bypass -File deploy\install.ps1`
- Linux: `sh deploy/install.sh`

Then open http://localhost:8090. The desk password is in `.env`. After changing `.env`, run `docker compose up -d`.

## Public address (Tailscale)

`deploy/tailscale` runs a small extra Tailscale container that puts the map at `https://suvai.<your tailnet>.ts.net`, open to anyone
(Tailscale Funnel). It is a device of its own, so other apps on the same computer keep their addresses. With the map running:

```
docker compose -f deploy/tailscale/compose.yml up -d
docker compose -f deploy/tailscale/compose.yml logs tailscale
```

The first time, open the sign-in link from the log and approve the device. MagicDNS, HTTPS certificates and Funnel must be allowed in the
Tailscale admin console, and key expiry is best turned off for `suvai`, or it needs a new sign-in after some months.
To take the map offline again, run the first command with `down` instead of `up -d`. Updates of the map don't touch this container.
Tailscale addresses always end in `ts.net`. A domain name of our own is planned for later and needs another service in front.

## Who can open the review desk

`/desk` and its API always ask for the password. On top of that, when the site is reached through Tailscale:

- **Public visitors (Funnel)** get "Not found" for the desk. The map works.
- **Your own signed-in Tailscale devices** can open it, and so can your home network at port 8090.
- Any other reverse proxy gets "Not found" too, because it can't say who is asking.

Add the site's new address to the allowed websites of `GOOGLE_MAPS_API_KEY`, or visitors there see OpenStreetMap.

## How updates reach the server

1. A commit is pushed to `main`.
2. GitHub Actions runs the tests and starts the real container.
3. If both pass, the commit moves to the `live` branch.
4. The home server checks `live` every minute, rebuilds, and goes back to the old version if the new one is not healthy.

The server only makes outgoing connections, so no router port is opened. See `update.log` for history.
Anyone who can push to this repository can run code on the server, so keep that list short.
To undo a release, `git revert` the commit and push.

## Keys (all optional, in `.env`)

| Setting | Without it |
|---|---|
| `YOUTUBE_API_KEY` | Reads the newest 15 playlist videos only, can't tell when one is removed, and can't follow channels |
| `GOOGLE_PLACES_SERVER_KEY` | Automatic posting looks places up on OpenStreetMap only, which misses many small shops |
| `GEMINI_API_KEY` | You type in the restaurant and dishes, nothing is posted automatically, and channels can't be followed |

## What is posted automatically

The playlist is checked every `SYNC_HOURS` (3) hours, or at once with "Save and check now". A place goes on the map when:

- its name is on a sign, spoken or written in the description;
- it is clearly small and homely, not commercial, and a meal costs ₹200 or less (or no price is given);
- the video raises no concern, such as dirt or the shop having closed;
- Google finds exactly one shop with that name in the right town and street or area (with `GOOGLE_PLACES_SERVER_KEY`), or
  OpenStreetMap finds the shop, or its street, area or village, in the right part of Tamil Nadu or Puducherry.

If only the street or area is found, the public page says that the pin is approximate. Everything else waits under "To review" with
the reason. A second video of a place that is already on the map is added to that place. A place you remove is not posted again.
At most `GEMINI_DAILY_LIMIT` (50) videos are watched a day, or fewer when Google's own limits are reached first (see below). The rest follow the next day.

## Staying within Google's Gemini limits

Google limits requests a minute, input tokens a minute, requests a day and hours of YouTube video a day, and counts them for the whole Google project.
The app counts all of these itself (`src/limits.js`) and waits before it would go over. The free tier, read in
[AI Studio](https://aistudio.google.com/rate-limit) on 1 January 2027 (Google's [article](https://aistudio.google.com/docs/rate-limits) explains the limits
but does not list these models):

| Used for | Model | Requests a minute | Tokens a minute | Requests a day |
|---|---|---|---|---|
| Watching videos | `gemini-3.8-flash`, then `gemini-3.6-flash` | 5 each | 250,000 each | 20 each |
| Sorting channel videos by title | `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite` | 15 each | 250,000 each | 500 each |

- **So the free tier allows at most 40 videos a day, not 50**, and 8 hours of video in all: 40 videos of 12 minutes, or 16 of half an hour. A failed try counts too.
- The day starts at midnight Pacific time (1:30 pm in India, 12:30 pm in the American summer). The desk shows what is left.
- Videos over about 34 minutes are watched with fewer pictures a second, so that they fit in a minute's tokens. Over about 78 minutes they don't fit at all and
  wait on the desk to be filled in by hand.
- When Google says that the day is used up, for example because another app uses the same project, that model is not asked again until the next day.
- Without `YOUTUBE_API_KEY` the length of a video is not known, and 20 minutes are assumed until it has been watched.
- **With a paid plan**, put your numbers from AI Studio in `.env` as `GEMINI_RPM`, `GEMINI_TPM`, `GEMINI_RPD` (the lower of the two video models) and
  `GEMINI_VIDEO_HOURS=0` (no limit).

## Food stops on a journey

`/journey` asks for two towns, a day, when you leave and, if you like, when you arrive. It then shows the journey as a timeline with a stop for each meal.

- **Who is suggested**: places on the map that serve that meal, within 5 km of the road (or 2, 10 or 20), that you pass between 7 and 10:30 am, noon and 3 pm, or
  7 and 10 pm. Those nearest to the usual mealtime and the road, and known to be open, come first. Places whose hours or closing day clearly don't fit are left out.
- **When nothing fits**, the page says so for that stretch, shows the closest places we have, says when leaving a little earlier or later would fit, and links to a Google Maps search.
- **Times**: the time between leaving and arriving is spread evenly over the road, so your usual stops are part of the pace. Without an arrival time it is estimated
  from the road: driving time, 15% for traffic and half an hour for each meal. A journey can be up to 24 hours.
- The chosen stops open in Google Maps with one button, and the journey can be shared as a link. The last one is remembered on the visitor's own device only.
  "Use my location" picks the nearest town in the browser; the position is not sent to this app.
- **Cost: none.** Routes come from the free OpenStreetMap routing server of [FOSSGIS](https://routing.openstreetmap.de/about.html), without a key. It allows one request a second and no heavy
  use, so routes are kept in memory, a visitor can look up 20 new ones in ten minutes, and the whole site 1,500 a day (`src/route.js`). If the site outgrows that,
  Google's Routes API or a paid provider can take its place there.
- Towns are in `public/towns.js`, about 400 in Tamil Nadu, Puducherry and nearby. Add a line there for a missing one.

## Following YouTube channels

On the desk, under "YouTube channels", paste a channel's link (`https://www.youtube.com/@name`), choose the date to start from, and press
"Add channel". It needs both `YOUTUBE_API_KEY` and `GEMINI_API_KEY`. Then, at every check:

1. New videos since that date are listed. Live streams are read once they have ended.
2. Gemini reads only their titles and descriptions, 40 videos at a time. Clear misses, such as recipes, vlogs and big hotels, go to "Skipped" with the reason.
   A lighter Gemini model with its own, larger daily limit does this, so it takes nothing from the videos.
3. Likely videos are watched, newest first, and then those that the text says too little about.
4. The rules above and the stricter checks below decide what is posted, what waits under "To review" and what goes to "Skipped". A video with no eatery is skipped too.

**Stricter checks.** You don't pick these videos one by one, so a place from a channel must also pass these. Your playlist is not affected.

| | Posted | Waits for you | Skipped |
|---|---|---|---|
| Food | Breakfast, lunch or dinner | Not clear | Only snacks, tea, juice or sweets |
| Cleanliness | Clearly clean in the video | Not shown clearly | Dirt, flies, dirty vessels or old oil |
| Cooking | Not seen uncovered near the street | Uncovered near the street, but in a shop or stall | Uncovered on the open street |
| Place | A shop or house, or a covered stall with seats | Covered stall without clear seating, open street, or not clear | Chains and big restaurants |

A shop or home kitchen without seats is still posted when it passes the rest, because many only give parcels. When one video has several places, it is skipped only if
all of them are clear misses. Channel videos that were already waiting when these checks were added are watched once more. Places already on the map are not checked again.

- **Order**: videos in your playlist, and ones added one by one, always go first. A fifth of the day (8 of 40 videos, and of the video hours) is kept for them.
  A channel with hundreds of videos can take days or weeks. What is left is under "From channels, waiting".
- **A video skipped by mistake**: press "Bring back", and it is watched and waits on the desk for you. Or add it to your playlist to let it be posted automatically.
- **Change the start date**: add the same channel again with the new date.
- **Remove a channel**: its waiting videos go. Places on the map stay, and so does the credit for them.
- Old links like `youtube.com/c/name` don't work. Open the channel and copy the address that has an `@`.

## Locations from Google

Google allows its coordinates to be kept for 30 days and shown only on a Google map. So the app asks again after 20 days, hides a
place whose location is older than 29 days, and leaves these pins off the OpenStreetMap fallback. A pin you place by hand has no such limit.
To use it, enable "Places API (New)", create a key restricted to that API with no website restriction, and put it in `.env`.
It needs `GOOGLE_MAPS_API_KEY` as well.

## Data

Everything is in one file, `/data/suvai.json`, in the Docker volume `suvai-map_data`. Back it up with:

```
docker compose cp web:/data/suvai.json ./suvai-backup.json
```

Map and address search are from OpenStreetMap (credit must stay visible). Its free servers suit a small site;
for heavy traffic, move to a paid tile provider.

## Develop

`npm install`, `npm run dev`, `npm test`. Node 22 or newer. No build step.
