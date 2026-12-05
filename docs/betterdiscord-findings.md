# BetterDiscord feasibility findings (Discord desktop)

Date: 2026-12-05. Discord desktop stable on Windows 11, BetterDiscord 1.14.6,
probe `betterdiscord/SoundSyncProbe.plugin.js` v0.0.1. Voice call with 5-6 remote
participants, one of whom joined mid-call.

## Answer

**Feasible.** The desktop app exposes both things SoundSync needs: a live
audio level per remote user, and a per-user volume that can be set from code
without being saved to the account.

## What we found

| Question | Result |
| --- | --- |
| Media engine | Native (`discord_voice`); `DiscordNative` present. The page's `RTCPeerConnection` is not used for voice, so the Chrome extension's hook does not apply. |
| Stores | `MediaEngineStore`, `RTCConnectionStore`, `SpeakingStore`, `VoiceStateStore`, `SelectedChannelStore`, `UserStore` all found via `BdApi.Webpack.getStore`. |
| Voice connections | One (`context: 'default'`), reached through `getMediaEngine().eachConnection()`. It has `getStats` and `setLocalVolume`. |
| Per-user level | Yes. `getStats()` returns `rtp.inbound[<userId>][0]` with `audioLevel` (0..1), `audioDetected`, `ssrc`, `sinkWant` and decoder counters. Keyed directly by user ID, so no SSRC mapping is needed. |
| Level follows speech | Yes. The speaker rises to about -4..-20 dB, silent users read 0 (-inf). Matches `SpeakingStore`. |
| Join mid-call | The new user got their own `inbound` entry within a second ("Creating user ..." in Discord's log). |
| Stats cost | `getStats()` averages 1-3 ms. Polling every 250 ms is cheap; 100 ms should be fine too. |
| Energy counters | Not available (`totalAudioEnergy` / `totalSamplesDuration` missing). We must average `audioLevel` samples ourselves over a ~400 ms window. |
| Set volume (direct) | `connection.setLocalVolume(userId, v)` changes what we hear immediately (tested 30, 60, 1; audible). `MediaEngineStore.getLocalVolume` stays unchanged, so nothing is saved or synced. |
| Set volume (Discord action) | `setLocalVolume` action module found (`getByKeys('setLocalVolume','toggleSelfDeaf')`). This is the slider path and is saved to settings; do not use it for automatic gain. |
| Restore | Re-applying the stored `getLocalVolume` value restores the original. |

## Open questions

1. ~~Is `audioLevel` measured before or after the local volume?~~ **Before.**
   Users at a stored volume of ~18 (-15 dB) still peaked near 0 dBFS, which is
   impossible after the volume. Plugin v0.1.0 assumed "after", compensated for its
   own volume and cut people far too much; fixed in v0.1.1.
2. **Volume scale.** `getLocalVolume` returned values such as 13-37 for users
   whose sliders read differently; we need the mapping between the slider %, the
   stored value and the actual gain in dB before converting normalizer output.
3. **Rate limits.** How often can `setLocalVolume` be called without audible
   zipper noise or engine cost? Start at ~10 Hz with small steps.
4. **Overlap with Discord's own slider.** The automatic gain must multiply on top
   of the user's own slider value and restore it exactly on disable.

## Recommendation

Port the normalizer as a BetterDiscord plugin:

- Poll `getStats()` every ~100 ms, take `audioLevel` per user ID, and feed a
  per-user `Normalizer` (the same pure `src/normalizer.ts` logic, bundled into
  the plugin) using `SpeakingStore` or `audioDetected` as an extra VAD hint.
- Apply the result with `connection.setLocalVolume(userId, stored * gain)` only,
  never the saving action.
- Restore `getLocalVolume` values on stop, on leaving the call and per user on leave.

Probe fixes before the next round: accept a user name or ID, print tables as text
so they survive "Save as...", and reject non-ID strings in `setVolume*`.
