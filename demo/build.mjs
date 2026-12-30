// Builds demo/dist: the whole Kokal app (real UI + real server code) running in the browser,
// with SMTP, IMAP and DNS simulated. Publish the dist folder as an artifact, or open it from
// any static host. `npm run build:demo`
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');
const dist = path.join(here, 'dist');
const shim = (f) => path.join(here, 'shims', f);
const ALIAS = {
  express: shim('express.js'),
  multer: shim('multer.js'),
  nodemailer: shim('nodemailer.js'),
  imapflow: shim('imapflow.js'),
  mailparser: shim('mailparser.js'),
  'node:sqlite': shim('sqlite.js'),
  'node:dns/promises': shim('dns.js'),
  'node:crypto': shim('node-crypto.js'),
  'node:async_hooks': shim('async-hooks.js'),
  'node:fs': shim('fs.js'),
  'node:path': shim('path.js'),
  exceljs: path.join(root, 'node_modules/exceljs/dist/exceljs.min.js'),
  'csv-parse/sync': path.join(root, 'node_modules/csv-parse/dist/esm/sync.js'),
};
const REPLACE = { [path.join(root, 'src/config.js')]: shim('config.js'), [path.join(root, 'src/health.js')]: shim('health.js'), [path.join(root, 'src/technician.js')]: shim('technician.js'), [path.join(root, 'src/crypto.js')]: shim('crypto-app.js'), [path.join(root, 'src/mail/smtp-probe.js')]: shim('smtp-probe.js') };

const demoPlugin = {
  name: 'kokal-demo',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      if (ALIAS[args.path]) return { path: ALIAS[args.path] };
      if (args.path.startsWith('.') && args.resolveDir) {
        const p = path.resolve(args.resolveDir, args.path);
        if (REPLACE[p]) return { path: REPLACE[p] };
      }
      return undefined;
    });
    // The UI is used unchanged except for CSV export: downloads are blocked in the preview.
    b.onLoad({ filter: /public[\\/]app\.js$/ }, (args) => {
      let s = fs.readFileSync(args.path, 'utf8');
      const from = 'location.href = `/api/contacts.csv?${new URLSearchParams(filter())}`;';
      if (!s.includes(from)) throw new Error('app.js export line changed: update demo/build.mjs');
      s = s.replace(from, 'window.kokalExport(`/api/contacts.csv?${new URLSearchParams(filter())}`);');
      return { contents: s, loader: 'js' };
    });
  },
};

const out = await build({
  entryPoints: [path.join(here, 'boot.js')],
  bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, write: false, legalComments: 'none',
  inject: [shim('globals.js')],
  define: { global: 'globalThis' },
  plugins: [demoPlugin],
  logLevel: 'warning',
});

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
fs.writeFileSync(path.join(dist, 'kokal-demo.js'), out.outputFiles[0].contents);
fs.copyFileSync(path.join(root, 'node_modules/sql.js/dist/sql-wasm-browser.wasm'), path.join(dist, 'sql-wasm.wasm'));
fs.copyFileSync(path.join(root, 'node_modules/sql.js/dist/sql-asm.js'), path.join(dist, 'sql-asm.js'));

let html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8') + fs.readFileSync(path.join(here, 'demo.css'), 'utf8');
html = html
  .replace('<title>Kokal CRM</title>', '<title>Kokal CRM Demo</title>')
  .replace('<link rel="stylesheet" href="/styles.css">', () => `<style>\n${css}\n</style>`)
  .replace('<body>', '<body>\n  <div id="demo-boot"><div class="demo-boot-card"><span class="demo-logo">K</span><b>Kokal CRM demo</b><span id="demo-boot-msg">Loading…</span></div></div>')
  .replace('<script type="module" src="/app.js"></script>', '<script src="kokal-demo.js"></script>');
if (!html.includes('kokal-demo.js') || !html.includes('demo-boot')) throw new Error('index.html changed: update demo/build.mjs');
fs.writeFileSync(path.join(dist, 'index.html'), html);
for (const f of fs.readdirSync(dist)) console.log(`demo/dist/${f}  ${(fs.statSync(path.join(dist, f)).size / 1024).toFixed(0)} KB`);
