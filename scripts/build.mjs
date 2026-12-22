// Builds the one-file player and the editor page.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const player = await build({
  entryPoints: ['src/index.ts'], bundle: true, write: false, target: 'es2021', format: 'esm', minify: true,
  banner: { js: '/* MoodStems player, MIT licence */' },
});
const source = player.outputFiles[0].text;
await writeFile('dist/moodstems.min.js', source);

// Not minified, so "view source" on the page shows the real thing.
const editor = await build({
  entryPoints: ['src/editor.ts'], bundle: true, write: false, target: 'es2022', format: 'iife',
  define: { PLAYER_SOURCE: JSON.stringify(source), EXAMPLE_PAGE: JSON.stringify(await readFile('site/example.html', 'utf8')) },
});
const code = editor.outputFiles[0].text;
if (/<\/script/i.test(code)) throw new Error('The editor code would close its own script tag');
const page = await readFile('site/index.html', 'utf8');
const marker = '/* MOODSTEMS */';
if (!page.includes(marker)) throw new Error(`site/index.html has no ${marker} marker`);
await mkdir('dist/site', { recursive: true });
await writeFile('dist/site/index.html', page.replace(marker, () => code));

console.log(`dist/moodstems.min.js: ${source.length} bytes, ${gzipSync(source).length} gzipped`);
