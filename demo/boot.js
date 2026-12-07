// Demo entry: start SQLite in the browser, restore this viewer's saved demo (IndexedDB),
// start the in-browser Kokal server, then load the real UI.
import initSqlJs from 'sql.js/dist/sql-wasm-browser.js';

const KEY = 'kokal-demo-v3';
const idb = (() => {
  const open = () => new Promise((res, rej) => { const r = indexedDB.open('kokal-demo', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); };
  return {
    get: (k) => tx('readonly', (s) => s.get(k)).catch(() => null),
    set: (k, v) => tx('readwrite', (s) => s.put(v, k)).catch(() => null),
    del: (k) => tx('readwrite', (s) => s.delete(k)).catch(() => null),
  };
})();

const status = (t) => { const el = document.getElementById('demo-boot-msg'); if (el) el.textContent = t; };

async function loadSql() {
  try {
    return await initSqlJs({ locateFile: () => new URL('sql-wasm.wasm', location.href).href });
  } catch (e) {
    console.warn('[demo] WebAssembly SQLite unavailable, using the JavaScript build', e);
    status('Loading database (compatibility mode)…');
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'sql-asm.js'; s.onload = res; s.onerror = rej; document.head.append(s); });
    return globalThis.initSqlJs();
  }
}

async function bootDemo() {
  status('Starting database…');
  const SQL = await loadSql();
  const saved = await idb.get(KEY);
  let raw;
  try { raw = saved ? new SQL.Database(saved) : new SQL.Database(); } catch { raw = new SQL.Database(); }
  globalThis.__kokalSqlDb = raw;

  status('Starting Kokal…');
  const ui = await import('./ui.js');
  const main = await import('./main.js');
  const { db } = await import('../src/db.js');

  // Save the database to IndexedDB a moment after anything changes.
  let dirty = false;
  let saving = false;
  const save = async () => {
    if (!dirty || saving) return;
    saving = true;
    dirty = false;
    try {
      const bytes = raw.export();        // sql.js frees prepared statements here
      db.invalidate();
      raw.exec('PRAGMA foreign_keys = ON;');
      await idb.set(KEY, bytes);
    } catch (e) { console.warn('[demo] save failed', e); } finally { saving = false; }
  };
  setInterval(save, 4000);
  window.addEventListener('pagehide', () => { dirty = true; save(); });
  const markDirty = () => { dirty = true; };

  await main.start({ fresh: !saved, notify: ui.notify, markDirty });
  if (!saved) { dirty = true; await save(); }
  ui.install({ reset: async () => { await idb.del(KEY); location.reload(); }, fresh: !saved });

  status('');
  document.getElementById('demo-boot')?.remove();
  await import('../public/app.js');
}

bootDemo().catch((e) => {
  console.error(e);
  status(`The demo could not start: ${e.message}`);
});
