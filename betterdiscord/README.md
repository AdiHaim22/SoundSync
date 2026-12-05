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
3. Enable **SoundSync** in the plugin list.

## Using it

- **During a call:** click the SoundSync button next to **Voice Connected** (bottom
  left), or press **Ctrl+Alt+S**. A small panel opens with on/off, target volume,
  reaction speed and everyone in the call (people who are talking move to the top):
  incoming level, what you hear, the correction or the reason there is none
  (learning…, at max, excluded, muted), and an **Auto** switch per person.
  Escape or a click outside closes it, unless you **pin** it (pin icon). Drag the
  panel by its header to move it; it remembers where you put it (double-click the
  header to put it back above the button). A green dot on the button means it is
  currently balancing someone.
- **Profiles:** one click switches target, reaction speed and limits together
  (Gaming, Chill, Movie night). "+ Save current" stores your own (up to 8); × deletes.
- **Per person:** click a name and pick a mode:
  - **Auto:** balanced, with an optional personal target (±6 dB) and "Relearn this person".
  - **Manual:** a fixed volume you choose (0–200%), not balanced.
  - **Mute:** silent on your side for this call (Discord's own mute is separate).

  Right-click someone in Discord for a quick **SoundSync auto-balance** switch.
- **Full settings:** the gear icon next to SoundSync in the plugin list opens the same
  dashboard with stats. Max boost, max cut and "Reset learned levels" are under
  **Advanced** (or **More settings** in the call panel).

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
- Discord's own "is speaking" signal is used as an extra check, so keyboard and
  breathing noise between phrases don't move the measured level.
- Your Discord volume sliders are not used while SoundSync balances someone
  (everyone is brought to the same level); they come back when it is off.
- If SoundSync can't read the call (for example after a Discord update), it gives
  everyone their Discord volume back and shows a message.
- No audio is recorded, stored or sent anywhere.

Dev previews (no Discord needed), served by `node tests/serve.mjs`:
`tests/bd-preview.html` (dashboard with simulated people; build it with
`npx esbuild tests/bd-preview.ts --bundle --outfile=dist/bd-preview.js`) and
`tests/bd-plugin-preview.html` (the built plugin in a mock Discord).

Debug from the console (Ctrl+Shift+I, needs BetterDiscord's DevTools setting):
`const ss = BdApi.Plugins.get('SoundSync').instance`, then `ss.help()`,
`ss.status()` (current table), `ss.debug()` (table every second), `ss.open()`.

## Build

Sources are in [`src/`](src); the plugin file is generated:

```powershell
npm run build:bd
```

`SoundSyncProbe.plugin.js` is the feasibility probe used to find all this;
results in [docs/betterdiscord-findings.md](../docs/betterdiscord-findings.md).
