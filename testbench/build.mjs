// Builds testbench/dist/index.html: the test-bench page with Kokal's real classifier,
// pacing and domain-planner code bundled inline (one self-contained HTML file).
import { build } from 'esbuild';
import fs from 'node:fs';
const out = await build({ entryPoints: [new URL('./entry.js', import.meta.url).pathname], bundle: true, format: 'iife', globalName: 'Kokal', platform: 'browser', minify: true, write: false, target: 'es2020', legalComments: 'none' });
const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const page = fs.readFileSync(new URL('./page.html', import.meta.url), 'utf8').replace('/*__KOKAL_BUNDLE__*/', () => js);
fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./dist/index.html', import.meta.url), page);
console.log(`testbench/dist/index.html ${(page.length / 1024).toFixed(0)} KB`);
