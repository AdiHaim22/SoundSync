# VoiceBalance

Chrome (MV3) extension that will normalize the loudness of each participant in a
voice call, on the listener's side only. **Current state: Phase 1 feasibility probe**
for Discord web. Nothing is recorded, stored, or sent anywhere.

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

## Phase 1 probe

`src/content-main.ts` runs in the page's MAIN world at `document_start` and:

- wraps `RTCPeerConnection` and logs every remote audio track (id, mid, stream ids, add/remove, mute/unmute);
- polls `getStats()` to map each track to its SSRC (and flags CSRCs = server-side mixing);
- on Discord, passively reads the voice gateway "Speaking" events to map SSRC → user id;
- measures a 400 ms rolling RMS (dBFS) per track with an `AnalyserNode`;
- logs how the page plays remote audio (`<audio>` element vs. Web Audio);
- exposes `window.__vb` for manual gain experiments. Type `__vb.help()` in the console.

Local sanity test without Discord: `node tests/serve.mjs`, open
`http://localhost:5179/tests/loopback.html`, click Start. Expected levels: -12 and -30 dBFS.
