# Working on Suvai Map

- Purpose: small, homely, hygienic, low-cost, non-commercial eateries for everyday meals. Not restaurants in general.

- Plain Node with no framework or build step. Keep it that way unless the person asks.
- Run `npm test` before every commit. A push to `main` that passes is installed on the home server within minutes.
- Never commit `.env` or anything in `data/`.
- Nothing from YouTube or Gemini goes public without approval on the review desk.
- Don't store Google Maps content. Coordinates come from OpenStreetMap or from a pin placed by hand.
  A pasted Google Maps link is kept as a link only; its location just moves the desk's map view.
  Google place IDs may be stored. Google results (Places search) only move the view; the person clicks to place the pin.
- Maps go through `public/mapkit.js` (Google when GOOGLE_MAPS_API_KEY is set, else Leaflet). Don't call `L.` or `google.` elsewhere.
- `public/*.js`: build elements with `h()`. Never put outside text into `innerHTML`.
- Change `deploy/update.sh` and `deploy/update.ps1` together.
