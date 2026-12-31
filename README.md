# Suvai Map

A map of small, homely, clean and low-cost eateries in Tamil Nadu (home kitchens, messes, idli shops,
roadside stalls) where people can get their everyday breakfast, lunch and dinner without cooking at home.
Places come from a YouTube playlist of food reviews, or are added by hand on the review desk.

- **Map** (`/`): search and filter by city, meal, type of place, price of a meal, monthly plan, veg or non-veg, and reviewer.
- **Review desk** (`/desk`): set the playlist, review new videos, add places by hand, place pins, and switch automatic posting on or off.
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
| `YOUTUBE_API_KEY` | Reads the newest 15 playlist videos only, and can't tell when one is removed |
| `GOOGLE_PLACES_SERVER_KEY` | Automatic posting looks places up on OpenStreetMap only, which misses many small shops |
| `GEMINI_API_KEY` | You type in the restaurant and dishes, and nothing is posted automatically |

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
