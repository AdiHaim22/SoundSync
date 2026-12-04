# SoundSync privacy policy

_Last updated: December 4, 2026_

SoundSync is a browser extension that balances the volume of each person in a
Discord voice call, on your computer only. This policy explains what it does
and does not do with your data.

## In short

SoundSync does not collect, send, sell or share any data. Everything happens
inside your browser.

## Audio

- SoundSync measures the loudness of each incoming voice in a Discord call and
  adjusts its volume, using your browser's built-in Web Audio API.
- Audio is processed in real time, in memory only. It is never recorded, never
  saved to disk and never sent anywhere.
- SoundSync does not access your microphone or change what other people hear.

## What is stored on your computer

SoundSync saves your settings in your browser's extension storage
(`chrome.storage.local`), on your device only:

- General settings, such as the on/off state, target volume and audio preset.
- Per-person preferences you set, such as mute, manual volume or excluding
  someone from automatic balancing. These are keyed by the Discord user ID of
  that person, and may include a display name you typed for them.

You can turn off "Remember individual user settings" in the audio settings,
and removing the extension
deletes all of its stored data.

## What is not collected

- No analytics, tracking, cookies or advertising.
- No network requests of its own. SoundSync never contacts any server.
- No personal information, messages or browsing history is read or transmitted.

## Permissions

- **Access to discord.com**: needed to run on Discord's web app and process the
  call audio in that tab. SoundSync does not run on any other website.
- **storage**: saves your settings locally, as described above.
- **sidePanel**: lets you open the SoundSync dashboard in Chrome's side panel.

## Changes

If this policy changes, the new version will be published at this address with
a new date.

## Contact

Questions? Open an issue on the project's GitHub page.
