# SoundSync

**Stop riding the volume sliders.** SoundSync is a Chrome extension that
automatically evens out how loud each person sounds in a Discord voice call,
so the quiet friend and the loud friend end up at the same level for you.

It only changes what *you* hear. Nobody else in the call is affected, and no
audio ever leaves your computer.

> Built with [Claude](https://claude.com/claude-code) (Anthropic's AI coding
> assistant) as a for-fun side project to make everyday calls a bit nicer.

---

## Why

Everyone in a call has a different mic, distance, gain and voice. Setting every
Discord user slider to the same percentage does not make them sound equally
loud. SoundSync listens to each person separately, measures how loud they
actually are, and adjusts each one toward a single target volume that you pick.

## What it does

- **Per-person auto volume**: each participant gets their own gain, adjusted smoothly while they talk.
- **One target**: a single "target volume" slider for everyone.
- **No noise boosting**: gain only adapts while someone is speaking, so silence and background hiss are never pumped up.
- **Shout protection**: sudden loud moments are pulled down quickly, and a final limiter prevents clipping.
- **Per-user control**: exclude someone from auto mode, mute them, set a manual volume, give them their own target or limits. Settings are remembered.
- **Live dashboard**: input level, output level and the correction applied, per person. Three views: compact list, cards, mixer.
- **Side panel or pop-out window**: keep the dashboard open next to Discord.
- **Clean off switch**: turning it off restores Discord's own volumes exactly.

## Privacy

- All processing happens locally in your browser with the Web Audio API.
- No audio is recorded, stored or sent anywhere. The extension makes no network requests.
- The only thing saved is your settings (target volume, per-user preferences) in `chrome.storage`.
- It only runs on `discord.com`.

Full policy: [PRIVACY.md](PRIVACY.md).

## Install

### Option A: Chrome Web Store (easiest)

SoundSync is published as an **unlisted** extension: it does not show up in
store search, but anyone with the link can install it in one click and get
updates automatically. Ask for the link.

### Option B: from a release ZIP

1. Download the latest `soundsync-x.y.z.zip` from the [Releases](../../releases) page and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.
4. Pin the SoundSync icon from the puzzle-piece menu.

### Option C: build from source

Requires [Node.js](https://nodejs.org/) 22+.

```powershell
git clone https://github.com/AdiHaim22/SoundSync.git
cd SoundSync
npm install
npm run build
```

Then load the `dist` folder with **Load unpacked** as above.
After rebuilding, click the reload icon on the extension card and reload the Discord tab.

## How to use

1. Open [discord.com/app](https://discord.com/app) in Chrome (the web version, not the desktop app).
   If Discord was already open before you installed the extension, reload the tab.
2. Join a voice channel.
3. Click the SoundSync icon. You will see everyone in the call with live meters.
4. Set the **target volume**. Everyone is pulled toward that level as they speak.
5. Click a person to open their settings (exclude, mute, manual volume, own target).
6. Use the power toggle to turn everything off and get Discord's normal audio back.

Tip: give it a few seconds of someone talking before judging. It adapts gradually on purpose, so speech keeps its natural dynamics.

## How it works

```text
Discord WebRTC ──► per-person audio track
                        │
                        ├─► AnalyserNode ──► measure loudness (RMS, ~400 ms window)
                        │                          │
                        │                   voice activity gate
                        │                          │
                        │                   gain = target − measured (dB),
                        │                   clamped and smoothed
                        │                          ▼
                        └─────────────────► GainNode ──► limiter ──► speakers
```

1. **Hooking the call.** A content script runs in the page at `document_start`,
   before Discord creates its connections, and wraps `RTCPeerConnection`. Every
   incoming audio track (one per participant on Discord) is picked up as it arrives.
2. **Who is who.** Each track is mapped to a Discord user via its SSRC and
   Discord's own "speaking" events, then matched to the names shown on the page.
3. **Measuring.** Each track feeds a Web Audio `AnalyserNode`. A rolling RMS
   level is computed while the person is speaking; a gate with hysteresis and a
   hangover time decides when they are speaking.
4. **Correcting.** The normalizer (`src/normalizer.ts`, pure TypeScript with no
   browser dependencies, unit tested) computes the needed correction in dB,
   clamps it to a configurable range, and smooths it with separate attack and
   release times so there are no jumps.
5. **Playing.** While enabled, each person is played through their own `GainNode`
   and a shared safety limiter, and Discord's own `<audio>` element is kept silent.
   Discord's mute, deafen and output device are mirrored. Disabling or excluding
   someone hands audio back to Discord with its original volume.

## Limitations

- **Discord web only** for now. Google Meet and Zoom web are possible future targets.
- **Discord desktop app:** the extension does not work there. A separate, experimental
  [BetterDiscord plugin](betterdiscord/README.md) does, but BetterDiscord breaks
  Discord's terms of service, so use it at your own risk.
- Chrome (and Chromium-based browsers such as Edge or Brave), version 116+.

## Project structure

```text
src/
  content-main.ts      MAIN-world hook: RTCPeerConnection, playback, engine wiring
  content-bridge.ts    isolated world: settings sync and popup messaging
  normalizer.ts        pure DSP/AGC algorithm (no DOM, no Web Audio)
  engine.ts            runs one normalizer per participant
  audio-monitor.ts     per-track analysers
  services/discord.ts  Discord-specific participant mapping
popup/                 dashboard UI (plain HTML/CSS/TS, no framework)
tests/                 Vitest tests and local test pages
docs/                  feasibility findings and Discord test guide
```

## Development

```powershell
npm run watch      # rebuild on change
npm test           # Vitest unit tests (normalizer, settings)
npm run typecheck
npm run package    # store build (no source maps) -> release/soundsync-<version>.zip
```

- Releasing: bump `version` in both `manifest.json` and `package.json`, run `npm run package`,
  then upload the ZIP. Store texts and permission justifications: [docs/store-listing.md](docs/store-listing.md).
- Icon: `icons/icon.svg` is the source; `python scripts/make-icons.py` (needs Pillow) regenerates the PNGs.

- `node tests/serve.mjs` serves local test pages without Discord:
  - `http://localhost:5179/tests/loopback.html`: two tones at -12 and -30 dBFS over a local RTCPeerConnection.
  - `http://localhost:5179/tests/popup-preview.html`: the dashboard with simulated participants.
- On a Discord tab, the console exposes `window.__vb` for debugging. Type `__vb.help()`.
- Full Discord test walkthrough: [docs/discord-test-guide.md](docs/discord-test-guide.md).
- Feasibility research (Phase 1): [docs/poc-findings.md](docs/poc-findings.md).

## Credits

Made for fun and a better quality of life on voice calls, built together with
[Claude](https://claude.com/claude-code) by Anthropic.
