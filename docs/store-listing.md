# Chrome Web Store listing

Ready-to-paste texts for the developer dashboard. Visibility: **Unlisted**.

## Package

Run `npm run package`, then upload `release/soundsync-<version>.zip`.
Bump `version` in both `manifest.json` and `package.json` before each new upload
(the script refuses to run if they differ).

## Store listing tab

**Name**: SoundSync

**Summary** (max 132 characters):

> Automatically evens out how loud each person sounds in Discord voice calls. Only on your side. Audio never leaves your computer.

**Description**:

> Tired of turning one friend up and another down all call long? SoundSync listens to each person in a Discord voice call separately and automatically brings everyone to the same volume, the one you choose.
>
> How it works
> • Each person gets their own automatic volume, adjusted smoothly while they talk.
> • One target volume slider for everyone.
> • Silence and background noise are never boosted.
> • Sudden shouts are pulled down quickly, and a limiter prevents distortion.
> • Per-person control: exclude someone, mute them, set a manual volume or their own target.
> • Live dashboard with input level, output level and the correction applied for each person. Can be docked in the side panel.
> • Turning it off restores Discord's own volumes exactly.
>
> Privacy
> All processing happens locally in your browser. No audio is recorded, stored or sent anywhere, and the extension makes no network requests. Only your settings are saved, on your device.
>
> Works with Discord in the browser (discord.com). It does not work with the Discord desktop app.
>
> A for-fun project, built with Claude by Anthropic.

**Category**: Communication (alternative: Accessibility)

**Language**: English

**Graphic assets**:

- Store icon: `icons/icon-128.png`
- Screenshots: at least 1, up to 5, 1280x800 or 640x400 (PNG or JPEG).
  Suggested: dashboard in a call (list view), mixer view, per-user settings, side panel next to Discord.
- Small promo tile (440x280): optional.

## Privacy practices tab

**Single purpose**:

> Balances the loudness of each participant in a Discord web voice call, locally in the browser, so everyone sounds equally loud to the listener.

**Permission justifications**:

- `storage`: Saves the user's settings (on/off, target volume, per-person preferences) locally on the device.
- `sidePanel`: Lets the user open the SoundSync dashboard in Chrome's side panel next to the Discord tab.
- Host permission `https://discord.com/*`, `https://*.discord.com/*`: The extension must run in the Discord web app to measure and adjust the volume of each incoming voice in a call. It runs on no other site.

**Remote code**: No, I am not using remote code. (All JavaScript is bundled in the package.)

**Data usage**: check none of the data types. Certify:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL**: public link to `PRIVACY.md` (see the hosting note in the README).

## Distribution tab

- Visibility: **Unlisted** (only people with the link can find and install it).
- Regions: all.
