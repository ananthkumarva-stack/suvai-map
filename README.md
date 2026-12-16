# Suvai Map

Restaurants from a YouTube playlist of food reviews, on a map. Add a video to the playlist, check the
details on the review desk, and it appears on the map.

- **Map** (`/`): search and filter by city, cuisine, veg or non-veg, and reviewer. Each dish links to its moment in the video.
- **Review desk** (`/desk`): set the playlist, review new videos, place pins. Nothing goes public without approval.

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
| `GEMINI_API_KEY` | You type in the restaurant and dishes. With it, drafts are filled in for you to check |

## Data

Everything is in one file, `/data/suvai.json`, in the Docker volume `suvai-map_data`. Back it up with:

```
docker compose cp web:/data/suvai.json ./suvai-backup.json
```

Map and address search are from OpenStreetMap (credit must stay visible). Its free servers suit a small site;
for heavy traffic, move to a paid tile provider.

## Develop

`npm install`, `npm run dev`, `npm test`. Node 22 or newer. No build step.
