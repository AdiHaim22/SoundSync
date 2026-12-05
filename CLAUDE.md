# SoundSync

A browser extension (Chrome, Manifest V3) that automatically normalizes the loudness of each participant in a voice/video call, on the listener's side only. First target: Discord web. Later targets: Google Meet, Zoom web, and eventually desktop apps.

Communicate with me (the user) in Hebrew. Keep code, comments, identifiers and commit messages in English.

Environment: Windows 11, VS Code, Git. No ML. No audio leaves the machine, nothing is recorded or stored.

## The core problem

Participants speak at very different perceived loudness (mic, distance, gain, voice). Setting every participant's Discord volume slider to the same percentage does not equalize what we actually hear. The extension measures the real loudness of each participant independently and applies a per-participant gain to match one user-defined target.

## Critical risk: do the feasibility check FIRST

Everything depends on getting a separate audio track per participant. Do NOT build the full product before this is answered. Phase 1 is a proof of concept whose only job is to answer these questions with evidence, per service:

1. Can we intercept the remote audio tracks (hook `RTCPeerConnection`, `ontrack`, `getReceivers()`)?
2. Is there one track per participant, or are they mixed into one or a few tracks (Google Meet may use a small fixed number of mixed streams)?
3. Can we map a track to a specific participant (via track id, mid, SSRC, or DOM correlation)?
4. Can we measure each track's level (Web Audio `AnalyserNode`)?
5. Can we change its level in code without breaking playback (route through a `GainNode`, or adjust the element that plays it)?

Deliver a short written report (`docs/poc-findings.md`) with what worked, what did not, and a recommendation for the implementation method. If per-participant tracks are not available on a service, say so clearly and propose the best fallback (for example global AGC on the mixed output).

## Phase 1 plan (start here)

1. Scaffold a Manifest V3 extension with TypeScript and a simple bundler (Vite or esbuild). Load unpacked in Chrome.
2. Add a content script injected at `document_start` in the page's MAIN world (`"world": "MAIN"` in the manifest), so it can wrap `window.RTCPeerConnection` before the site creates connections.
3. Log, for every remote audio track: track id, mid, stream ids, the owning connection, and when it is added or removed.
4. Attach an `AnalyserNode` to each remote track and log a rolling RMS in dBFS, so I can see whether the values follow individual speakers.
5. Try applying a `GainNode` to one track and confirm that I can hear the change.
6. Write `docs/poc-findings.md`.

Stop after Phase 1 and report to me before starting Phase 2.

## Phase 2: the algorithm (independent of any service)

Build it as a pure, framework-free module in `src/normalizer.ts` with no dependency on Discord, the DOM or Web Audio, so it can be reused anywhere and unit tested.

Per participant, per audio block:

1. Measure RMS over a rolling window of about 300-500 ms (LUFS can come later).
2. Voice activity detection: simple energy gate with hysteresis and a hangover time. Do not update the gain while the participant is silent, so background noise is never boosted.
3. `gain = target / measured`, computed in the dB domain.
4. Clamp the correction (for example between -12 dB and +12 dB, configurable).
5. Smooth the gain over time with separate attack and release time constants (for example attack ~50 ms, release ~500 ms). No sudden jumps. Do not normalize each sample, to keep natural speech dynamics.
6. Final safety limiter (`DynamicsCompressorNode` or a lookahead limiter) to prevent clipping.
7. Keep independent state per participant. Handle join and leave. Multiple people talking at once must work.

Test with synthetic signals (sine waves at known levels, speech-like bursts with silence, whispers and shouts) using Vitest. A Python simulation for tuning parameters is optional.

## Phase 3 and later

- Integration: connect the normalizer to the real tracks using the method chosen in Phase 1. Participant list, join and leave.
- Popup UI: on/off toggle, one master target slider, participant list, input and output level meters, current gain per participant, exclude-participant toggle, reset. Plain HTML/CSS first, React only if needed. Persist settings in `chrome.storage`, and restore the original behavior fully when disabled.
- Testing and tuning: different speaker levels, parallel speech, long calls, CPU and memory, latency, audio quality.
- Then Google Meet and Zoom web. Desktop apps are a separate investigation later.
- BetterDiscord (decided 2026-12-05): the user chose to explore a BetterDiscord plugin for the Discord desktop app, knowing that client mods break Discord's terms of service (risk to the account of anyone who installs it). Keep it a separate, opt-in deliverable in `betterdiscord/`; the Chrome extension stays the main product. Start with a feasibility probe (can we get per-user levels and set per-user volume?) before porting anything. No other client modification (no patching Discord's files, no BetterDiscord forks).

## Suggested structure

```text
SoundSync/
├── manifest.json
├── src/
│   ├── content-main.ts        # MAIN-world hook for RTCPeerConnection
│   ├── content-bridge.ts      # isolated-world messaging to the popup
│   ├── audio-monitor.ts       # per-track analysers
│   ├── normalizer.ts          # pure DSP/AGC logic, no DOM
│   ├── volume-controller.ts   # applies gain to tracks
│   └── services/
│       ├── discord.ts         # service-specific participant mapping
│       └── meet.ts
├── popup/
├── tests/
├── docs/
└── README.md
```

## Working rules

- Small, working steps. Commit after each one with a clear message.
- Explain in Hebrew what you did and what I should try (load the extension, open a call, what to look for in the console).
- If something cannot be done as the plan assumes, tell me instead of working around it silently.
- Ask before adding heavy dependencies.
- Privacy is a hard requirement: no network calls with audio data, no recording, no persistence of audio.

## First task

Create the project scaffold and the Phase 1 content script, then tell me exactly how to load it in Chrome and test it in a Discord web voice channel with at least two other people (or two other accounts).
