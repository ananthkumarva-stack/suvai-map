# Working on Suvai Map

- Purpose: small, homely, hygienic, low-cost, non-commercial eateries for everyday meals. Not restaurants in general.

- Plain Node with no framework or build step. Keep it that way unless the person asks.
- Keep `README.md`, `.env.example` and this file up to date with every change (Kumar asked for this).
- Run `npm test` before every commit. A push to `main` that passes is installed on the home server within minutes.
- Never commit `.env` or anything in `data/`.
- Playlist and channel videos go on the map by themselves (Kumar asked for this), but only when every check in `src/autopost.js` and `src/locate.js` passes.
  Anything doubtful waits on the review desk with a reason in `draft.hold`. Keep it that way: no guessed names or places in public.
- A place that a person removes, or a video they bring back from Skipped, is never posted automatically again (`noAuto`).
- Channel videos (`src/channels.js`, `source: 'channel'`) never go ahead of the person's own: playlist and single videos first, with part of the day kept for them.
  Places from them must pass the stricter checks in `channelMiss` and `channelHold` (`src/autopost.js`): Kumar wants clean places for everyday meals, with a shop and
  some seating preferred but not required. These checks don't apply to the playlist.
  Only clear misses are skipped without a person, always with the reason in `skippedWhy`. When unsure, watch the video or leave it on the desk.
- Every Gemini request goes through `ask` in `src/analyse.js`, which takes its turn from `src/limits.js` first (Kumar asked to stay within all of Google's limits).
  Never call Gemini around it. Retries and the second model count too. A new model needs its free limits there, from aistudio.google.com/rate-limit.
- The home page credits every followed channel and every channel with a video on the map. Keep that.
- YouTube data must be refreshed within 30 days, so every stored video is read again at each check (`doSync`).
- Don't store Google Maps content. Coordinates come from OpenStreetMap or from a pin placed by hand. One exception, `src/google.js`:
  coordinates from the Places API are kept with `googleAt`, refreshed after 20 days, dropped before 30, and shown only on a Google map.
- `GOOGLE_PLACES_SERVER_KEY` is secret. Never send it to a browser. Only `GOOGLE_MAPS_API_KEY` is public.
  A pasted Google Maps link is kept as a link only; its location just moves the desk's map view.
  Google place IDs may be stored. Google results (Places search) only move the view; the person clicks to place the pin.
- The desk is never public: `deskHidden` in `src/server.js` hides it from Tailscale Funnel and unknown proxies. New desk pages and APIs must stay behind it.
- The public address comes from `deploy/tailscale`, a Compose project of its own, so its problems can't roll back an update. Keep it separate.
  Don't touch the computer's own Tailscale (`serve` or `funnel`): Immich's address is there.
- Maps go through `public/mapkit.js` (Google when GOOGLE_MAPS_API_KEY is set, else Leaflet). Don't call `L.` or `google.` elsewhere.
- Journey page (`/journey`): `public/plan.js` decides, without touching the page, and runs in the browser and in tests. `public/journey.js` only draws.
  Say honestly when a stretch has no place; never stretch the rules to fill a meal. Places with Google locations are matched only there, never in `src/`.
- Routes come from a free community server with strict rules (`src/route.js`): keep the queue, the limits, the memory of answers and the credit on the page.
  Visitors may only ask for towns in `public/towns.js`. Typing a town must not call any map service.
- `public/*.js`: build elements with `h()`. Never put outside text into `innerHTML`.
- Change `deploy/update.sh` and `deploy/update.ps1` together.
