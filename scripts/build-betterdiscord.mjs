// Builds the BetterDiscord plugin: betterdiscord/src/plugin.ts -> betterdiscord/SoundSync.plugin.js
// One readable (not minified) CommonJS file with BetterDiscord's meta header.

import * as esbuild from 'esbuild';
import { readFile } from 'node:fs/promises';

const pkg = JSON.parse(await readFile('package.json', 'utf8'));
const VERSION = '0.1.0';

const header = `/**
 * @name SoundSync
 * @author AdiHaim22
 * @description Automatically evens out how loud each person sounds in voice calls, on your side only. Never changes your saved Discord volumes. No audio is recorded or sent anywhere.
 * @version ${VERSION}
 * @source https://github.com/AdiHaim22/SoundSync
 */
// Generated from betterdiscord/src (SoundSync ${pkg.version}). Edit the sources, then run npm run build:bd.
`;

await esbuild.build({
  entryPoints: ['betterdiscord/src/plugin.ts'],
  outfile: 'betterdiscord/SoundSync.plugin.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'chrome120',
  minify: false,
  sourcemap: false,
  legalComments: 'none',
  banner: { js: header },
  // BetterDiscord expects module.exports to be the plugin class itself.
  footer: { js: 'module.exports = module.exports.default;' },
  logLevel: 'warning',
});
console.log(`[build:bd] ok -> betterdiscord/SoundSync.plugin.js (v${VERSION})`);
