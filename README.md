# Whirl Holiday Mixtape

An interactive 3D holiday card: a greeting note, an 80s-style cassette player in the snow, and a
two-sided mixtape. It is a static site with no build step. Three.js and the fonts are bundled in
this folder, so nothing loads from a third-party CDN.

## Preview locally

```bash
npm start
```

Then open http://localhost:4173. (Opening `index.html` straight from disk will not work; browsers
only load the scripts over http.)

## Put it on the Webflow site

Webflow cannot host a folder of scripts and audio, so the card is hosted separately and embedded.

1. Upload this whole folder to any static host over HTTPS: Netlify, Cloudflare Pages, Vercel,
   GitHub Pages, or a Whirl subdomain such as `mixtape.whirlinc.com`.
2. In Webflow, add an **Embed** element where the card should appear (custom code needs a paid
   Webflow plan) and paste this, with your own address:

```html
<div style="position:relative;width:100%;height:100vh;height:100svh;min-height:620px">
  <iframe
    src="https://YOUR-CARD-ADDRESS/"
    title="Whirl Holiday Mixtape"
    allow="autoplay"
    style="position:absolute;inset:0;width:100%;height:100%;border:0"
  ></iframe>
</div>
```

The card fills whatever box the iframe is given. It looks best full-width and at least 620 px tall.

## Swap in the recorded audio

1. Copy the files into `audio/`.
2. In `config.json`, set `sideAAudioUrl` and `sideBAudioUrl` to their paths (one file, or a list
   played in order). See `audio/README.md`.
3. Re-upload the folder.

Recordings pass through the same tape hiss, wow/flutter and mechanical sounds as the placeholder.
Keep the audio in this folder: files on another domain only work if that server sends CORS headers.
If a file is missing or will not load, that side falls back to the synth rather than going silent.

## Swap in the cassette label and edit the copy

1. Open the card with `?edit=1` on the end of the address. A **Customize** button appears.
2. Upload the label artwork, edit the titles or note, and audition audio. Changes preview live in 3D.
3. Click **Export config.json**, replace `config.json` in this folder with the download, and re-upload.

Edits are only a draft in your own browser until that export is uploaded; visitors always see
what is in `config.json`.

Label artwork is a full-bleed sticker, 92 × 39 mm (2760 × 1170 px works well). The reel window is
cut out of the centre automatically. Side B reuses Side A's artwork unless it gets its own.

## Track list

The list icon in the dock opens the track card. The names and times are placeholders until the
final edit is done. Update them in the Customize drawer (`?edit=1`, one line per track such as
`01:00 Kelly`) or directly under `tracks` in `config.json`.

## Link preview image

`preview.png` (1200 × 630) is the thumbnail for links to the card. Two things to do once the
card has an address:

- In `index.html`, change `content="preview.png"` to the full address, for example
  `https://YOUR-CARD-ADDRESS/preview.png`. Link scrapers ignore relative paths.
- If people will share the Webflow page rather than the card's own address, the preview comes
  from Webflow: upload `preview.png` as that page's Open Graph image in its page settings.

## Listening analytics

The card sends listening events to the Webflow page around it, and a short script in that
page's custom code (footer) passes them to the site's Google tag. The script only accepts
messages from the card's own address. Events, all prefixed `mixtape_`:

| Event | When | Details |
| --- | --- | --- |
| `mixtape_insert` | "Insert mixtape" pressed | |
| `mixtape_track_play` | a track starts playing (once per track per visit) | `side`, `track` |
| `mixtape_track_jump` | a track picked from the track list | `side`, `track` |
| `mixtape_side_flip` | the tape is turned over | `to_side`, `trigger` (eject, auto, track) |
| `mixtape_progress` | 25/50/75/100% of a side actually heard | `side`, `percent` |
| `mixtape_listen_minute` | each full minute actually played | `minute` (count events for total minutes) |
| `mixtape_note_reopen` | the note reopened while listening | |
| `mixtape_tape_hiss` | tape hiss switched on or off | `enabled` |

To see track names and sides in reports, register `track`, `side`, `percent` and `trigger`
as event-scoped custom dimensions in Google Analytics (Admin → Custom definitions).

## Locking

Without `?edit=1` there is no editing chrome at all. To switch `?edit=1` off for good, export with
**Lock the card** ticked (it writes `"locked": true`). Adding `?locked=1` to the address does the
same for one link. To edit a locked card again, set `"locked": false` in `config.json`.

## config.json

| Key | Meaning |
| --- | --- |
| `greetingTitle`, `noteBody`, `senderName` | The note. `greetingTitle` is an optional heading (empty by default). Blank lines in `noteBody` separate paragraphs. |
| `brandName` | Brand name printed on the cassette label. The player itself carries the WHIRLMAN wordmark. |
| `sideATitle`, `sideBTitle` | Cassette label titles, also shown in the dock. |
| `artworkDataUrl`, `artworkBDataUrl` | Label artwork per side: an image path or an embedded image. |
| `artworkShowText` | Print the side badge and title over the artwork. |
| `sideAAudioUrl`, `sideBAudioUrl` | `null` for the synth, a file path, or a list of paths. |
| `synthDurationSec`, `synthDurationSecB` | Length in seconds of the placeholder Side A and Side B. Ignored once a side has recorded audio. |
| `tracks` | The track list card: for each side, a list of `{ "title": "Kelly", "start": 60 }` (start in seconds). Tapping a track winds the tape to it. |
| `endOfSide` | `flip_then_stop` (A flips to B, B stops), `stop`, or `loop`. |
| `locked` | `true` disables `?edit=1`. |

## Files

- `index.html`, `css/styles.css`: page and styles
- `js/player-machine.js`: the player state machine (pure, unit-tested)
- `js/config.js`: config loading, draft and export
- `js/audio-engine.js`: synth placeholder, recorded-file playback, tape effects, sound effects
- `js/scene.js`, `js/label.js`: the 3D scene and the cassette label artwork
- `js/main.js`: wires everything together
- `js/analytics.js`: listening events sent to the page around the card
- `preview.png`: link preview image
- `vendor/three/`, `fonts/`: bundled Three.js (MIT), Poppins, JetBrains Mono (SIL OFL) and Rock Salt (Apache 2.0)

## Tests

```bash
npm test
```

Adding `?debug=1` exposes `window.__mixtape` in the browser console for inspecting state.
