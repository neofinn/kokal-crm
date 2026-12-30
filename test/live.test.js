import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-live-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('the live number moves when something a page shows changes, not for settings or no-op writes', async () => {
  const db = await import('../src/db.js');
  const v0 = db.liveVersion();
  db.setSettings({ send_gap_sec: '25' });
  db.run("INSERT INTO mx_cache (domain, provider) VALUES ('x.test', 'other')");
  assert.equal(db.liveVersion(), v0, 'settings and caches do not refresh pages');
  const id = Number(db.run("INSERT INTO contacts (email) VALUES ('live@x.test')").lastInsertRowid);
  const v1 = db.liveVersion();
  assert.notEqual(v1, v0, 'a new contact does');
  db.run("UPDATE contacts SET status = 'interested' WHERE id = ?", id + 999);
  assert.equal(db.liveVersion(), v1, 'an update that changed nothing does not');
  db.run("UPDATE contacts SET status = 'interested' WHERE id = ?", id);
  assert.notEqual(db.liveVersion(), v1);
});

test('open pages learn the code changed: /api/live carries a fingerprint of the page\'s files', async () => {
  const { appBuildId } = await import('../src/routes/api.js');
  const id = appBuildId();
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.equal(appBuildId(), id, 'the same while the app runs (it changes when an update restarts it)');
  const src = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(src, /app !== LIVE\.app && !userBusy\(\)\) \{ location\.reload\(\)/, 'the page reloads itself, never while someone types');
});
