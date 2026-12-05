# SoundSync for the Discord desktop app (BetterDiscord)

An optional, separate version of SoundSync for the Discord **desktop** app,
as a [BetterDiscord](https://betterdiscord.app) plugin.

> **Warning:** BetterDiscord is a client modification and breaks Discord's
> terms of service. Using it puts your account at (low but real) risk. The
> Chrome extension for Discord in the browser does not have this problem.

## Install

1. Install BetterDiscord from [betterdiscord.app](https://betterdiscord.app) (official site only).
2. Download [`SoundSync.plugin.js`](SoundSync.plugin.js) and put it in the plugins folder:
   Discord **User Settings → BetterDiscord → Plugins → Open Plugins Folder**
   (or `%appdata%\BetterDiscord\plugins`).
3. Enable **SoundSync** in the plugin list. The gear icon next to it opens the settings:
   on/off, target level, max boost and cut, and a live list of who is in the call
   with an "Auto" checkbox per person.

## How it works

- Every 100 ms it reads each person's audio level from Discord's own voice
  connection statistics (`getStats()`, one entry per user).
- The same normalizer as the Chrome extension (`src/normalizer.ts`) computes a
  per-person correction, only while that person is talking.
- The correction is applied as that person's volume **on the current call only**
  (`connection.setLocalVolume`). Your saved Discord volume sliders are never
  changed, and turning SoundSync off, unchecking someone, or leaving the call
  gives everyone their slider volume back.
- Discord allows at most +6 dB of boost per person, so very quiet people can
  only be brought up that far. People who are muted in Discord are left alone.
- No audio is recorded, stored or sent anywhere.

Debug from the console (Ctrl+Shift+I, needs BetterDiscord's DevTools setting):
`__soundsync.status()` prints the current table, `__soundsync.debug()` prints it every second.

## Build

Sources are in [`src/`](src); the plugin file is generated:

```powershell
npm run build:bd
```

`SoundSyncProbe.plugin.js` is the feasibility probe used to find all this;
results in [docs/betterdiscord-findings.md](../docs/betterdiscord-findings.md).
