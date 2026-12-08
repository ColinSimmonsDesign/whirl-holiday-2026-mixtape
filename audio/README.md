# Audio

Drop the recorded mixtape files in this folder, then point `config.json` at them:

```json
"sideAAudioUrl": "audio/side-a.mp3",
"sideBAudioUrl": "audio/side-b.mp3"
```

Several tracks on one side play in order:

```json
"sideAAudioUrl": ["audio/a1.mp3", "audio/a2.mp3", "audio/a3.mp3"]
```

MP3 plays in every browser. While a value is `null`, that side uses the built-in synth placeholder.
