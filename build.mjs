import * as esbuild from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
// --release: the store build (no source maps, separate folder so dist/ stays the dev build).
const release = process.argv.includes('--release');
const outdir = release ? 'release/soundsync' : 'dist';
const STATIC = [
  ['manifest.json', 'manifest.json'],
  ['popup/popup.html', 'popup.html'],
  ['popup/popup.html', 'sidepanel.html'], // same page, docked in Chrome's side panel
  ['popup/popup.css', 'popup.css'],
  ['icons/icon-16.png', 'icons/icon-16.png'],
  ['icons/icon-32.png', 'icons/icon-32.png'],
  ['icons/icon-48.png', 'icons/icon-48.png'],
  ['icons/icon-128.png', 'icons/icon-128.png'],
];

const copyStatic = {
  name: 'copy-static',
  setup(build) {
    build.onEnd(async (result) => {
      if (result.errors.length) return;
      await mkdir(`${outdir}/icons`, { recursive: true });
      for (const [from, to] of STATIC) await copyFile(from, `${outdir}/${to}`);
      console.log(`[build] ${new Date().toLocaleTimeString()} ok -> ${outdir}/`);
    });
  },
};

const options = {
  entryPoints: {
    'content-main': 'src/content-main.ts',
    'content-bridge': 'src/content-bridge.ts',
    popup: 'popup/popup.ts',
  },
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome111',
  sourcemap: release ? false : 'inline',
  logLevel: 'warning',
  plugins: [copyStatic],
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[build] watching for changes...');
} else {
  await esbuild.build(options);
}
