# Phase 1 findings: Discord web

Date: 2026-12-04. Chrome on Windows 11, Discord web (discord.com), one voice
channel with 4–5 remote participants. Probe: `src/content-main.ts` (MAIN world,
`document_start`). Participant ids and names are omitted from this document.

## Summary

**Per-participant normalization on Discord web is feasible.** Every remote
participant arrives as a separate audio track, each track maps reliably to a
Discord user, each can be measured independently (also during overlapping
speech), and each can be attenuated or boosted audibly without breaking playback.

| # | Question | Result |
|---|----------|--------|
| 1 | Intercept remote audio tracks? | ✅ Yes. Subclassing `window.RTCPeerConnection` at `document_start` catches Discord's single connection and every `track` event. |
| 2 | One track per participant? | ✅ Yes. One recv transceiver and one audio track per remote user (4 users → 4 tracks, mids 2–5). No CSRCs, so no server-side mixing. |
| 3 | Map track → participant? | ✅ Yes. Voice gateway op 5 (Speaking) gives `user_id ↔ ssrc`; `getStats()` `inbound-rtp` gives `ssrc ↔ trackIdentifier`. Verified by ear for all 4 participants. |
| 4 | Measure each track's level? | ✅ Yes. `AnalyserNode` per track, 400 ms RMS. Levels follow the person speaking, and simultaneous speakers show up as separate tracks on the same line. |
| 5 | Change one track's level? | ✅ Yes, by two methods (below). Both are audible and affect only that participant. |

## How Discord plays remote audio

- **Connection setup:** one `RTCPeerConnection` with `unified-plan`, `max-bundle` and
  `encodedInsertableStreams: true`.
- **End-to-end encryption (DAVE) is active.** Discord logs `encryptor` / `decryptor`.
  Decryption happens in the encoded transform before the track, so Web Audio
  receives decrypted PCM and measurement is unaffected.
- **Playback through a detached `<audio>` element per track** (`new Audio()`, not in the
  DOM), with `srcObject` set to that participant's stream. Setting this element's
  `volume` to 0 fully silenced the participant, so it is the audible path.
- **Per-user volume:** Discord sets `element.volume` per participant from the
  right-click "User Volume" slider. The values we observed (0.18–0.34) come from
  sliders the user had set by hand.
- **`muted` toggling:** Discord sets `element.muted` when the user mutes or unmutes a
  participant locally (right-click → Mute). It is not automatic.
- **Web Audio as well:** Discord also calls `AudioContext.createMediaStreamSource()` on
  every remote track. The element test shows this graph is not the audible path. It is
  probably used for speaking detection or visualization.
- **Leave and rejoin:** when a user leaves, their track is removed from its stream but
  does not fire `ended`. On rejoin the user gets a new transceiver (new mid, new track).
  The SSRC mapping updated correctly.

## Level-control methods tested

**A. Route through our `GainNode`.** The track goes from a `MediaStreamSource` through a
`GainNode` to our `AudioContext` destination, and the page element is set to
`volume = 0`.

- `-15 dB` → clearly quieter; `+10 dB` → clearly louder.
- No doubling or echo, and the output reached the user's Bluetooth headphones.
- Unlimited boost range.
- Caveats:
  - We must mirror Discord's own state: per-user volume, `muted`, deafen, and the
    output device (`sinkId`). The probe does not do this yet.
  - It adds one more Web Audio graph.

**B. Set the page element's `volume`.**

- `volume = 0` → silent, so this also works.
- Zero change to the audio path, and Discord keeps control of the device and mute state.
- Range is limited to `[0, 1]`. Boost headroom is only `1 / discordVolume`, which at the
  observed 0.18–0.34 means +9 to +15 dB.
- Discord overwrites the value whenever it changes per-user volume. Our `volume` setter
  hook can catch this.

## Measured spread between participants

The raw track levels, measured before Discord's volume, differed by about 10 dB in
average speech RMS. For example, one participant averaged about -26.5 dBFS and another
about -36.2 dBFS. This confirms the core problem the extension is meant to solve.

## Recommendation for Phase 3 (Discord)

1. **Measure** on the raw track with our `AnalyserNode`, as the probe does now.
2. **Apply the correction by default through the element's `volume` (method B).** Hook
   the `volume` setter so that:
   - Discord's intended value is remembered as `pageVolume`;
   - the value actually applied is `min(1, base × correction)`, where `base` is
     `pageVolume` or 1, depending on the slider decision under "Open questions".

   This keeps Discord's mute, deafen and device selection fully working, and removing
   the hook restores the original behavior exactly.
3. **Fall back to method A** (our `GainNode`) only when a participant needs more boost
   than the element allows. If we do that, mirror `muted`, `volume` and `sinkId` from
   the element.
4. **Remove participants on leave:** handle `removetrack` and the voice gateway op 13
   (client disconnect). Today the probe only handles `ended`, so tracks of users who
   left stay in its list.

## Open questions

- **How should our correction combine with Discord's per-user sliders?** Today users set
  these sliders by hand to compensate for loud and quiet people, which is exactly what
  VoiceBalance automates. Options:
  - ignore the slider while VoiceBalance is on, and give back Discord's value when it is
    turned off;
  - multiply our correction by the slider, treating it as a personal preference.

  Proposed default: ignore it, with a setting to respect it. To be decided in Phase 3.
- The voice gateway mapping depends on JSON op 5 messages on the main thread. If Discord
  moves these to binary or to a worker, we would fall back to correlating with the DOM
  speaking indicator.
