# Berlin Kvetch

Cartoon figures hidden on objects around Berlin. Each figure has a
transparent card with the drawing and a tiny map (no QR codes):

1. The map on the card leads to the spot; the drawing on the card shows what to look for.
2. At the spot, open the app and tap **Open camera**.
3. When the camera frame matches the reference photos of the object, the sound player opens.
   The figure only talks while the round **Kvetch** button is held: press = play (and the
   figure animates), release = pause (and the figure freezes on its drawing).
4. The only other screen is the **collection** (reachable from camera and player): which figures are unlocked.

Static site — HTML / CSS / JS, no framework. Unlocks are remembered per browser.

**Live at https://berlin-kvetch.chismes.de** (statichost.eu, custom subdomain).
Direct figure links: `https://berlin-kvetch.chismes.de/?f=<figure-folder>` — e.g. `?f=worm-man`.

## Folders

```
index.html        the app (camera · player · collection)
cards.html        print sheet for the cards (drawing + map) — not linked from the app
js/app.js         views, camera, unlock, player, collection
js/alignment.js   photo matching (MobileNet embeddings, loaded only on the camera)
css/style.css     Editorial Noir styling (design/DESIGN.md)
tools/build.mjs   scans figures/ → figures/index.json
figures/          ONE FOLDER PER FIGURE — see figures/README.md
```

## Adding content

Everything for a figure goes into its own folder, `figures/<figure>/`:

| Folder | What goes in | Notes |
|---|---|---|
| `drawing/` | the cartoon | one file; PNG with transparent background or SVG |
| `audio/` | the sound | one file; mp3 or m4a |
| `photos/` | photos of the object | 6–10 from the card's spot, different light/weather; HEIC is fine |
| `animation/` | numbered frames `01.png`, `02.png`, … | optional; see below |
| `meta.json` | title, subtitle, location, order, `fps`, `scale` (e.g. `1.25` = drawing 25% bigger on player and camera) | |

**Animation:** the frames play in number order, looping like a gif, only while
the Kvetch button is held and the audio plays. When it stops, the figure rests on
the drawing. `01.png` must be identical to the drawing. Speed is 3 frames per
second; set e.g. `"fps": 4` in `meta.json` to change it per figure. Without
frames (or with just one) the drawing simply stays still.

**Optional texts in `meta.json`** (all shown only if set):

| Field | Where it shows |
|---|---|
| `"hint": "…"` | **Feel stuck?** (start page and camera): hidden behind "Show hint" per figure |
| `"about": "…"` | **About this spot** on the player, i.e. only after unlocking (`\n` = new paragraph) |
| `"question": {"q": "What number is on the door?", "a": ["12", "twelve"]}` | **Can't unlock?** on the camera (after 45 s at a GPS-confirmed spot): a right answer unlocks. Answers are stored only as hashes; case, accents and punctuation don't matter |
| `"kiez": "Schöneberg"` | groups figures; the collection shows progress per kiez, a complete kiez gets a poster to share |
| `"bonus": true` (+ `"kiez"`) | the kiez's reward figure (e.g. all figures arguing): unlocked when every other figure of that kiez is found. Needs drawing + audio, no photos |

**Can't unlock? → Unlock anyway:** offered when GPS puts the phone within 50 m (accuracy ≤ 35 m)
for 60 s and the drawing showed at least partly (≥ 5 inliers) during that time.

Then run `./push.sh` (or double-click `Push to website.command`). It runs
`node tools/build.mjs`, which lists per figure what it found (drawing, audio,
photos, animation frames), and publishes.

## URLs

| URL | Opens |
|---|---|
| `/?f=worm-man#listen` | player (only if already unlocked) |
| `/#collection` | collection |
| `/find.html` | the camera — the **only** way to unlock a figure is the camera match (no Unlock button, test URL options ignored) |
| `/?f=worm-man` | that figure's player if already unlocked, otherwise the camera |
| `/demo` | **demo** for showing the app anywhere: same app, but the camera has a figure picker + **Unlock** button (no camera → a photo of the spot). Demo unlocks last for the browser session only and never appear in the real collection. Test options only work here: `find.html?demo&unlock=15&show=5&spread=0.25`, `find.html?demo&celebrate=<id>` |

## Figure links

Each figure has a direct link, `https://berlin-kvetch.chismes.de/?f=<figure-folder>`:

| Figure | Link |
|---|---|
| Worm Man | `https://berlin-kvetch.chismes.de/?f=worm-man` |
| Rosa Needs Sun | `https://berlin-kvetch.chismes.de/?f=rosa-needs-sun` |
| Claudia Doesn't Get It | `https://berlin-kvetch.chismes.de/?f=claudia-doesnt-get-it` |
| Lil Sphynx | `https://berlin-kvetch.chismes.de/?f=lil-sphynx` |
| Sphynx | `https://berlin-kvetch.chismes.de/?f=sphynx` |
| Fritz the Disappointed Optimist | `https://berlin-kvetch.chismes.de/?f=fritz-the-disappointed-optimist` |
| Kevin the Imp | `https://berlin-kvetch.chismes.de/?f=kevin-the-imp` |
| Klaus the Rules Guy | `https://berlin-kvetch.chismes.de/?f=klaus-the-rules-guy` |
| Worm Orgy | `https://berlin-kvetch.chismes.de/?f=worm-orgy` |
| Sad Lego (test figure) | `https://berlin-kvetch.chismes.de/?f=sad-lego` |

A new figure gets `?f=` + its folder name in `figures/`. Folder names can be
changed freely (no printed QR codes depend on them).

## Making the cards

Open `cards.html` on the deployed site, check the app address at the top,
print on A4 transparency (63 × 88 mm cards, 3 × 3 per page). Maps need
`lat`/`lng` in each figure's `meta.json`.

## Matching

Same as before: every photo in `photos/` is embedded with MobileNet and
averaged; the live frame unlocks at cosine similarity ≥ 0.78
(`ALIGN_THRESHOLD` in `js/app.js`). The manual **Unlock** button on the
camera is temporary until matching is proven in the field.

## Finding a figure with the camera (`find.html`)

Unlisted test page: **https://berlin-kvetch.chismes.de/find.html** (add `?debug=1` for the readout).

1. **GPS pre-filter** — only figures within 75 m of the phone are checked. Figures
   without `lat`/`lng` in `meta.json` are always checked; no GPS permission → all are checked.
2. **Camera matching** — `js/matcher.js` (OpenCV.js, loaded from jsDelivr, ~3.5 MB):
   a few strong ORB feature points (max 400 per photo, 500 per camera frame), taken
   **only from each photo's match area** — the main façade / object — then a ratio test
   and a RANSAC homography (the geometry check). Background, sky, trees and anything an
   AI variant invented behind the object are ignored. ORB searches 10 image scales, so
   other cameras, frame sizes and zooming in (up to ~5×) still match.
   The score is the number of **inliers** (matches that agree on one geometric fit) and
   their **spread** (how much of the match area they span). Wrong spot: 0 inliers.
   Other photos of the same spot: 27–103.
3. **Overlay** — the best candidate's drawing fades in from 5 inliers on and is fully
   visible at 15.
4. **Unlock** — 15+ inliers spread over at least 25 % of the match area, on two checks
   in a row → saved like a normal unlock, then the player opens (`./?f=<id>#listen`).

### Match areas (`photos/<figure>-areas.json`)

Open **`/tools/area.html`** (on the live site, or locally via `python3 -m http.server`),
pick the figure, and tap around the main façade / object on each photo. "Use for all
photos" applies one area to every photo — fine for AI variants of the same shot.
"Show feature points" shows which points the matcher would use. Download the result as
`<figure>-areas.json` (e.g. `worm-man-areas.json`) into `figures/<figure>/photos/`, then push.
A plain `areas.json` also works. Without an area file the whole photo is used.

Only figures with photos in `photos/` can be found. More photos (different light, a few
steps left/right) make matching more reliable; one photo only works close to where it was taken.

Night: dark camera frames **and dark reference photos** get the same contrast boost (CLAHE). `?debug=1` shows brightness, night mode, torch capabilities / errors and GPS.

Tuning via URL: `?unlock=15` `?show=5` `?spread=0.25` `?radius=75` `?nogps=1` `?debug=1`.

## Builders page (`/builders/`)

Internal, unlisted (`noindex`), not linked from the app: **https://berlin-kvetch.chismes.de/builders/**

- Gallery of **all** figures, nothing locked, works on phone and computer. Each tile shows what is
  there: drawing · audio · number of photos · GPS · size.
- Tap a figure → camera with its drawing as overlay (same geometry and line-art look as the app camera).
  - **Drag** moves the drawing, **pinch** / Size slider / mouse wheel resizes it. **Copy size** gives
    `"scale": …` for `meta.json` (the app has no offset, so step left/right instead of moving the drawing).
  - **Ref. photo** fades a reference photo over the live image (‹ › switches photos), to find the exact
    standpoint. Without a camera (computer) the photo is shown instead, so drawings can be lined up at home.
  - Top line of the panel: GPS accuracy and distance/direction to the spot saved in `meta.json`.
    **Copy GPS** gives a `"location"` block with the current position. **Map** opens the saved spot.
  - **Snapshot** saves the current camera frame. First pick its type:
    - **Reference**: becomes a match photo
    - **Test**: kept apart; every build checks whether it would unlock
    - **Not here**: taken a few metres away or at a similar façade; every build checks it stays locked

    File name `<figure>--<type>--<date>.jpg`. The JPG carries a data record: GPS + accuracy,
    compass direction, drawing size and the drawing's position in the frame.
  - Snapshots are **kept on the phone** (in the browser) until you tap **Export ZIP** (camera panel or
    gallery). That saves all of them as one `kvetch-session-<date>.zip` — choose **Save to Files**. Don't
    route snapshots through the Photos app: it renames them and strips the data record. After the ZIP is
    safely in `inbox/`, tap **Clear**. Export the same day: Safari may delete stored site data after a
    week without visits.
  - Put the ZIP (or single snapshots) into **`inbox/`** in the project. The build unpacks ZIPs first
    (restoring any lost data record from the ZIP's `session.json`; the ZIP goes to `inbox/.unpacked/`), then files them:
    Reference → `figures/<figure>/photos/`, Test / Not here → `figures/<figure>/tests/`.
    It also fills `location` in `meta.json` from the snapshots **if it is missing**
    (GPS readings worse than ±15 m are ignored; an existing location is never overwritten, only
    differences reported) and **always** sets `scale` to the size used in the snapshots and prints the **field test**: per figure "would unlock x/y tests, z wrong
    unlocks", with inliers per snapshot (also in `figures/field-test.json`).
- Nothing is saved to the app's collection. Then run `node tools/build.mjs` / `./push.sh` as usual.

## Running locally

```bash
python3 -m http.server 8080   # then http://localhost:8080/?f=worm-man
```

Camera access needs HTTPS or localhost.
