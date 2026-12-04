# VoiceBalance

Chrome (MV3) extension that normalizes the loudness of each participant in a
voice call, on the listener's side only. **Current state: Phase 3, working on
Discord web**. The popup ("SoundSync" dashboard) has a target volume, live
in/out meters, three views (compact list, cards, mixer), per-user settings
(lock/exclude, mute, manual volume, own target, limits) and an audio settings
sheet with presets. It can also be docked in Chrome's side panel or popped out
into its own window (buttons in its header); both follow the Discord tab even
when another tab is active. Nothing is recorded, stored, or sent anywhere.

## How it works (Discord)

- `src/content-main.ts` (MAIN world, `document_start`) hooks `RTCPeerConnection`,
  measures each remote track with an `AnalyserNode`, and runs `src/normalizer.ts`
  per participant (`src/engine.ts`).
- While enabled, each participant is played through our `GainNode` → safety
  limiter → speakers, and Discord's own `<audio>` element is kept silent. Discord
  still reads and writes its own volume value (hooked), and its mute, deafen and
  output device are mirrored. Disabling or excluding restores Discord's value exactly.
- `src/content-bridge.ts` (isolated world) syncs settings from `chrome.storage`
  and relays popup requests. `popup/` is plain HTML/CSS/TS (no framework):
  `levels.ts` (pure status logic and the 0-100% scale: 70% = -24 dBFS, 0.4 dB per %),
  `views.ts` (rows/cards/strips/detail), `settings-panel.ts`, `source.ts` (real data),
  and `sim.ts`: a clearly labelled **simulation layer** for previewing without a call.
  It runs the real normalizer on synthetic levels and never writes real settings.

## Build

```powershell
npm install
npm run build      # or: npm run watch
```

Output goes to `dist/`. Load it via `chrome://extensions` → Developer mode →
**Load unpacked** → select the `dist` folder. After each rebuild, click the reload
icon on the extension card and reload the Discord tab.

## Normalizer (Phase 2)

`src/normalizer.ts` is the pure, framework-free algorithm: per-participant
speech-gated RMS (400 ms window), energy VAD with hysteresis and hangover,
clamped dB-domain correction, attack/release smoothing, and a peak ceiling.
No DOM or Web Audio dependency.

```powershell
npm test
```

## Debug console (`window.__vb`)

`src/content-main.ts` runs in the page's MAIN world at `document_start` and:

- wraps `RTCPeerConnection` and logs every remote audio track (id, mid, stream ids, add/remove, mute/unmute);
- polls `getStats()` to map each track to its SSRC (and flags CSRCs = server-side mixing);
- on Discord, passively reads the voice gateway "Speaking" events to map SSRC → user id;
- measures a 400 ms rolling RMS (dBFS) per track with an `AnalyserNode`;
- logs how the page plays remote audio (`<audio>` element vs. Web Audio);
- exposes `window.__vb` for debugging (`__vb.state()`, `__vb.levels()`, `__vb.name()`). Type `__vb.help()`.

Local tests without Discord (`node tests/serve.mjs`):
- `http://localhost:5179/tests/loopback.html`: two tones at -12 and -30 dBFS over a local RTCPeerConnection.
- `http://localhost:5179/tests/popup-preview.html`: the popup with simulated participants
  (in the extension: open the popup on a non-Discord tab and click "Preview with simulated data").

Testing on Discord: see `docs/discord-test-guide.md`.
