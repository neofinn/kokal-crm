import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-dup-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';

let db, dup;
before(async () => { db = await import('../src/db.js'); dup = await import('../src/duplicates.js'); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const company = (name, domain) => Number(db.run('INSERT INTO companies (name, domain) VALUES (?, ?)', name, domain).lastInsertRowid);
const contact = (v) => { const k = Object.keys(v); return Number(db.run(`INSERT INTO contacts (${k}) VALUES (${k.map(() => '?')})`, ...k.map((x) => v[x])).lastInsertRowid); };

test('keys: the same mailbox, name, LinkedIn and phone written differently', () => {
  assert.equal(dup.mailboxKey('John.Smith+news@gmail.com'), 'johnsmith@gmail.com');
  assert.equal(dup.mailboxKey('johnsmith@googlemail.com'), 'johnsmith@gmail.com');
  assert.equal(dup.mailboxKey('john.smith+x@acme.test'), 'john.smith@acme.test', 'dots matter outside Gmail');
  assert.equal(dup.nameKey({ first_name: 'José', last_name: "O'Neil" }), 'jose oneil');
  assert.equal(dup.nameKey({ full_name: 'Jose Maria ONeil' }), 'jose oneil');
  assert.equal(dup.nameKey({ first_name: 'John' }), '', 'one name alone never matches');
  assert.equal(dup.linkedinKey('https://www.linkedin.com/in/john-smith/?trk=x'), 'john-smith');
  assert.equal(dup.phoneKey('+1 (312) 555-0100'), dup.phoneKey('312.555.0100'));
  assert.equal(dup.phoneKey('555'), '');
});

test('finds duplicates, merges them into one, and remembers "Not duplicates"', () => {
  const acme = company('Acme', 'acme.test');
  const a = contact({ email: 'john@acme.test', first_name: 'John', last_name: 'Smith', company_id: acme, status: 'contacted' });
  const b = contact({ email: 'j.smith@acme.test', first_name: 'john', last_name: 'SMITH', company_id: acme, title: 'Buyer', phone: '312 555 0100', status: 'unsubscribed' });
  const c = contact({ email: 'jane.doe+x@gmail.com', first_name: 'Jane', last_name: 'Doe' });
  const d = contact({ email: 'janedoe@gmail.com' });
  const e = contact({ email: 'pat@other.test', linkedin: 'https://linkedin.com/in/pat-lee' });
  const f = contact({ email: 'pat.lee@else.test', linkedin: 'http://www.linkedin.com/in/pat-lee/' });
  contact({ email: 'john@gmail.com', first_name: 'John', last_name: 'Smith' });   // a free address: not the same company
  contact({ email: 'john@beta.test', first_name: 'John', last_name: 'Smith' });   // another company
  // A switchboard number on many people is not one person.
  for (const n of [1, 2, 3, 4]) contact({ email: `staff${n}@big.test`, phone: '+44 20 7946 0000' });

  const found = dup.findDuplicates();
  const sets = found.groups.map((g) => [...g.ids].sort((x, y) => x - y).join(','));
  assert.deepEqual(sets.sort(), [[a, b], [c, d], [e, f]].map((s) => s.sort((x, y) => x - y).join(',')).sort());
  const ab = found.groups.find((g) => g.ids.includes(a));
  assert.deepEqual(ab.why, ['name_company']);
  assert.ok(found.groups.find((g) => g.ids.includes(c)).why.includes('mailbox'));

  // History, lists and empty fields move to the one kept; an unsubscribe wins.
  const camp = Number(db.run("INSERT INTO campaigns (name) VALUES ('C')").lastInsertRowid);
  db.run("INSERT INTO messages (token, campaign_id, contact_id, to_email, status, label, sent_at) VALUES ('m1', ?, ?, 'j.smith@acme.test', 'sent', 'opened', datetime('now'))", camp, b);
  db.run("INSERT INTO messages (token, campaign_id, contact_id, to_email, status, label) VALUES ('q1', ?, ?, 'john@acme.test', 'queued', 'queued')", camp, a);
  db.run("INSERT INTO messages (token, campaign_id, contact_id, to_email, status, label) VALUES ('q2', ?, ?, 'j.smith@acme.test', 'queued', 'queued')", camp, b);
  const list = Number(db.run("INSERT INTO lists (name) VALUES ('L')").lastInsertRowid);
  db.run('INSERT INTO list_contacts (list_id, contact_id) VALUES (?, ?)', list, b);
  dup.mergeContacts(a, [a, b]);
  assert.equal(db.get('SELECT COUNT(*) n FROM contacts WHERE id = ?', b).n, 0, 'the other one is gone');
  const kept = db.get('SELECT * FROM contacts WHERE id = ?', a);
  assert.equal(kept.title, 'Buyer', 'empty fields filled');
  assert.equal(kept.status, 'unsubscribed', 'an unsubscribe on either wins');
  assert.deepEqual(JSON.parse(kept.extra).other_emails, ['j.smith@acme.test']);
  assert.equal(db.get('SELECT COUNT(*) n FROM messages WHERE contact_id = ?', a).n, 3, 'their emails moved');
  assert.equal(db.get("SELECT COUNT(*) n FROM messages WHERE contact_id = ? AND status = 'queued'", a).n, 1, 'one person gets one email per step');
  assert.equal(db.get('SELECT COUNT(*) n FROM list_contacts WHERE contact_id = ?', a).n, 1, 'lists moved');

  dup.ignoreDuplicates([e, f]);
  const after = dup.findDuplicates().groups.map((g) => g.ids);
  assert.equal(after.length, 1, 'only the Gmail pair is left');
  assert.ok(after[0].includes(c) && after[0].includes(d));
  assert.throws(() => dup.mergeContacts(c, [c]), /at least one other/);
});
