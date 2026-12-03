import * as esbuild from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

const watch = process.argv.includes('--watch');
const outdir = 'dist';

const copyStatic = {
  name: 'copy-static',
  setup(build) {
    build.onEnd(async (result) => {
      if (result.errors.length) return;
      await mkdir(outdir, { recursive: true });
      await copyFile('manifest.json', `${outdir}/manifest.json`);
      console.log(`[build] ${new Date().toLocaleTimeString()} ok -> ${outdir}/`);
    });
  },
};

const options = {
  entryPoints: { 'content-main': 'src/content-main.ts' },
  outdir,
  bundle: true,
  format: 'iife',
  target: 'chrome111',
  sourcemap: 'inline',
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
