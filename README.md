# Suvai Map

A map of small, homely, clean and low-cost eateries in Tamil Nadu (home kitchens, messes, idli shops,
roadside stalls) where people can get their everyday breakfast, lunch and dinner without cooking at home.
Places come from a YouTube playlist of food reviews and from YouTube channels that you follow, or are added by hand on the review desk.

- **Map** (`/`): search and filter by city, meal, type of place, price of a meal, monthly plan, veg or non-veg, and reviewer.
  The YouTube channels behind the map are credited with links below the list of places.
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
Google can take a few minutes to accept a change to the key. Then reload the page: a tab that was refused asks Google again after a minute.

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
At most `GEMINI_DAILY_LIMIT` (50) videos are watched a day; the rest follow the next day. Google's free tier has its own daily limits, which can be
lower (for example 8 hours of YouTube video). Videos over them wait and are tried again at the next checks.

## Following YouTube channels

On the desk, under "YouTube channels", paste a channel's link (`https://www.youtube.com/@name`), choose the date to start from, and press
"Add channel". It needs both `YOUTUBE_API_KEY` and `GEMINI_API_KEY`. Then, at every check:

1. New videos since that date are listed. Live streams are read once they have ended.
2. Gemini reads only their titles and descriptions, 40 videos at a time. Clear misses, such as recipes, vlogs and big hotels, go to "Skipped" with the reason.
   This does not count towards `GEMINI_DAILY_LIMIT`, but does count towards Google's own request limits.
3. Likely videos are watched, newest first, and then those that the text says too little about. The rules above decide what is posted and what waits under "To review".
4. A watched video with no eatery, or with only commercial restaurants, also goes to "Skipped".

- **Order**: videos in your playlist, and ones added one by one, always go first. 10 of the 50 daily videos (a fifth of a limit below 50) are kept for them.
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
