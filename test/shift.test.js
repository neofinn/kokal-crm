// Sending hours: time zones from office locations, and scheduling inside each company's office hours.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { guessTimeZone } from '../src/timezones.js';
import { shiftDays, shiftFrom, inShift, nextShiftOpening, scheduleInShift, localClock } from '../src/mail/pacing.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-shift-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 't.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';

test('finds the time zone from an office location, then the website', () => {
  const tz = (x) => guessTimeZone(x)?.tz ?? null;
  assert.equal(tz({ location: 'Austin, TX, United States' }), 'America/Chicago');
  assert.equal(tz({ location: 'San Francisco, CA' }), 'America/Los_Angeles');   // CA is California here, not Canada
  assert.equal(tz({ location: 'Perth, WA' }), 'Australia/Perth');              // not Washington state
  assert.equal(tz({ location: 'Washington, DC' }), 'America/New_York');
  assert.equal(tz({ location: 'Mumbai, IN' }), 'Asia/Kolkata');
  assert.equal(tz({ location: 'Atlanta, Georgia' }), 'America/New_York');     // the state, not the country
  assert.equal(tz({ country: 'Georgia' }), 'Asia/Tbilisi');
  assert.equal(tz({ city: 'Rotterdam' }), 'Europe/Amsterdam');
  assert.equal(tz({ location: 'Vancouver, BC, Canada' }), 'America/Vancouver');
  assert.equal(tz({ country: 'UAE' }), 'Asia/Dubai');
  assert.equal(tz({ location: 'Jebel Ali Free Zone, Dubai' }), 'Asia/Dubai');
  assert.equal(tz({ website: 'https://www.acme.co.uk/about' }), 'Europe/London');
  assert.equal(tz({ email: 'anna@firma.de' }), 'Europe/Berlin');
  assert.equal(tz({ website: 'acme.com' }), null);                            // .com says nothing
  assert.equal(guessTimeZone({ city: 'Pune', country: 'India' }).from, 'city');
  // Real cities anywhere: the region picks between cities of the same name.
  assert.equal(tz({ location: 'London, Ontario' }), 'America/Toronto');
  assert.equal(tz({ location: '12 Fore St, Portland, ME 04101' }), 'America/New_York');
  assert.equal(tz({ location: 'Portland, Oregon' }), 'America/Los_Angeles');
  assert.equal(tz({ city: 'Yekaterinburg', country: 'Russia' }), 'Asia/Yekaterinburg');
  assert.equal(tz({ city: 'Manaus', country: 'Brazil' }), 'America/Manaus');
  assert.equal(tz({ location: 'Bombay' }), 'Asia/Kolkata');
  assert.equal(tz({ location: 'Nairobi' }), 'Africa/Nairobi');
  assert.equal(tz({ location: 'Ulaanbaatar, Mongolia' }), 'Asia/Ulaanbaatar');
});

test('days wrap, and the shift opens at the start time on the next working day', () => {
  assert.deepEqual(shiftDays(1, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(shiftDays(0, 4), [0, 1, 2, 3, 4]);                  // Sunday to Thursday
  assert.deepEqual(shiftDays(6, 1), [6, 0, 1]);
  const shift = shiftFrom({ shift_start: '09:00', shift_end: '17:00', shift_first_day: '1', shift_last_day: '5' }, 'UTC');
  const fri = new Date('2026-12-11T18:00:00Z');                        // Friday 18:00 UTC
  assert.equal(inShift(shift, 'UTC', fri), false);
  assert.equal(nextShiftOpening(shift, 'UTC', fri).toISOString(), '2026-12-14T09:00:00.000Z');   // Monday 9:00
  // Friday 18:00 UTC is already Saturday in Tokyo; Tokyo opens Monday 9:00 JST = Monday 00:00 UTC.
  assert.equal(nextShiftOpening(shift, 'Asia/Tokyo', fri).toISOString(), '2026-12-14T00:00:00.000Z');
  // Inside the shift: right away.
  const tue = new Date('2026-12-08T10:30:00Z');
  assert.equal(scheduleInShift(shift, 'Europe/London', tue).getTime(), tue.getTime());
  // Outside: early in the next shift, never before it opens or after its first 90 minutes.
  for (const r of [0, 0.5, 0.999]) {
    const t = scheduleInShift(shift, 'America/New_York', new Date('2026-12-12T18:00:00Z'), () => r);   // Saturday
    const { day, minutes } = localClock(t, 'America/New_York');
    assert.equal(day, 1);
    assert.ok(minutes >= 9 * 60 && minutes < 9 * 60 + 90, `${minutes}`);
  }
  // Overnight and all-day shifts.
  const night = shiftFrom({ shift_start: '22:00', shift_end: '06:00', shift_first_day: '1', shift_last_day: '5' }, 'UTC');
  assert.equal(inShift(night, 'UTC', new Date('2026-12-08T03:00:00Z')), true);    // Tuesday 3:00, Monday's night shift
  assert.equal(inShift(night, 'UTC', new Date('2026-12-08T12:00:00Z')), false);
  const allDay = shiftFrom({ shift_start: '00:00', shift_end: '00:00', shift_first_day: '0', shift_last_day: '6' }, 'UTC');
  assert.equal(inShift(allDay, 'UTC', fri), true);
  // Daylight saving: New York's 9:00 is 14:00 UTC in winter and 13:00 UTC in summer.
  assert.equal(nextShiftOpening(shift, 'America/New_York', new Date('2026-07-10T22:00:00Z')).toISOString(), '2026-07-13T13:00:00.000Z');
});

let db, queue;
before(async () => {
  db = await import('../src/db.js');
  queue = await import('../src/mail/queue.js');
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('sending hours are your office\'s working hours, in the time zone of your office location', () => {
  assert.equal(queue.currentShift().byRecipient, false);                   // your office's time zone by default
  assert.deepEqual(queue.officeZone(), { tz: 'UTC', from: 'default' });
  db.setSettings({ physical_address: 'Acme Freight, 4 Marine Drive, Mumbai, India' });
  assert.deepEqual(queue.officeZone(), { tz: 'Asia/Kolkata', from: 'address' });
  db.setSettings({ office_location: 'Dubai' });
  assert.deepEqual(queue.officeZone(), { tz: 'Asia/Dubai', from: 'office' });
  db.setSettings({ shift_timezone: 'Europe/London' });
  assert.deepEqual(queue.officeZone(), { tz: 'Europe/London', from: 'manual' });  // set by hand wins
  db.setSettings({ shift_timezone: '', office_location: 'Mumbai, India' });
  assert.equal(queue.currentShift().tz, 'Asia/Kolkata');
});

test('each email is scheduled inside its company\'s office hours, in the company\'s own time zone', async () => {
  db.setSettings({ shift_start: '09:00', shift_end: '17:00', shift_first_day: '1', shift_last_day: '5', shift_by_recipient: '1' });
  db.run("INSERT INTO mail_accounts (name, from_email, smtp_host, role) VALUES ('s', 'hello@go.kokal.test', '127.0.0.1', 'outreach')");
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('t','s','b')").lastInsertRowid);
  const co = (name, extra) => Number(db.run(`INSERT INTO companies (name, location, website) VALUES (?, ?, ?)`, name, extra.location || null, extra.website || null).lastInsertRowid);
  const person = (email, companyId, extra = {}) => Number(db.run('INSERT INTO contacts (email, company_id, country) VALUES (?, ?, ?)', email, companyId, extra.country || null).lastInsertRowid);
  const tokyo = person('a@tokyo.test', co('Tokyo Co', { location: 'Osaka, Japan' }));
  const ny = person('b@ny.test', co('NY Co', { location: 'Brooklyn, NY, USA' }));
  const de = person('c@firma.de', co('Firma', { website: 'firma.de' }));
  const lone = person('d@gmail.com', null, { country: 'Brazil' });
  const nowhere = person('e@unknown.test', co('Unknown', {}));

  const r = queue.enqueue({ contactIds: [tokyo, ny, de, lone, nowhere], templateId: tpl, accountId: 'rotate' });
  assert.equal(r.queued, 5);
  const m = (email) => db.get('SELECT * FROM messages WHERE to_email = ?', email);
  assert.equal(m('a@tokyo.test').recipient_tz, 'Asia/Tokyo');
  assert.equal(m('b@ny.test').recipient_tz, 'America/New_York');
  assert.equal(m('c@firma.de').recipient_tz, 'Europe/Berlin');
  assert.equal(m('d@gmail.com').recipient_tz, 'America/Sao_Paulo');
  assert.equal(m('e@unknown.test').recipient_tz, 'Asia/Kolkata');          // unknown: your office's
  // Saved on the company, with where it came from, for the company page.
  assert.deepEqual({ ...db.get("SELECT timezone, timezone_from FROM companies WHERE name = 'Tokyo Co'") }, { timezone: 'Asia/Tokyo', timezone_from: 'city' });
  for (const e of ['a@tokyo.test', 'b@ny.test', 'c@firma.de', 'd@gmail.com', 'e@unknown.test']) {
    const msg = m(e);
    const at = new Date(`${msg.scheduled_at.replace(' ', 'T')}Z`);
    const shift = queue.currentShift();
    assert.ok(inShift(shift, msg.recipient_tz, at), `${e} at ${msg.scheduled_at} is inside 9–17 ${msg.recipient_tz}`);
  }
  assert.equal(r.later, db.get("SELECT COUNT(*) n FROM messages WHERE scheduled_at > datetime('now', '+1 second')").n);

  // A company's time zone set by hand wins, and its waiting emails follow it.
  const express = (await import('express')).default;
  const { api } = await import('../src/routes/api.js');
  const app = express().use('/api', api);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = (method, url, body) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(async (x) => ({ status: x.status, body: await x.json() }));
  try {
    const id = db.get("SELECT id FROM companies WHERE name = 'Unknown'").id;
    assert.equal((await call('PATCH', `/companies/${id}`, { timezone: 'Mars/Olympus' })).status, 400);
    assert.equal((await call('PATCH', `/companies/${id}`, { timezone: 'Europe/Paris' })).body.timezone_from, 'manual');
    assert.equal(m('e@unknown.test').recipient_tz, null);                   // worked out again when it is next looked at
    // Bad sending hours are refused with a plain message.
    assert.match((await call('PUT', '/settings', { shift_start: '9am' })).body.error, /time like 09:00/);
    assert.match((await call('PUT', '/settings', { shift_timezone: 'Nowhere/Land' })).body.error, /not a time zone/);
    assert.equal((await call('PUT', '/settings', { shift_first_day: '0', shift_last_day: '4' })).status, 200);
    const shift = (await call('GET', '/shift')).body;
    assert.deepEqual(shift.days, [0, 1, 2, 3, 4]);
    assert.equal(shift.office_tz, 'Asia/Kolkata');
    assert.equal(shift.office_tz_from, 'office');
    // Real places: search any city, and the one picked sets the exact time zone.
    const places = (await call('GET', '/places?q=springfield, il')).body;
    assert.deepEqual(places[0], { name: 'Springfield', region: 'Illinois', country: 'United States', cc: 'US', tz: 'America/Chicago', label: 'Springfield, Illinois, United States' });
    assert.equal((await call('GET', '/places?q=bombay')).body[0].tz, 'Asia/Kolkata');
    assert.equal((await call('GET', '/places?q=m')).body.length, 0);
    const zones = (await call('GET', '/zones')).body;
    assert.ok(zones.length > 300 && zones.some((z) => z.tz === 'Asia/Kathmandu' && z.country === 'Nepal'));
    assert.equal((await call('PUT', '/settings', { office_location: 'Springfield, Illinois, United States', office_location_tz: 'America/Chicago' })).status, 200);
    assert.deepEqual([(await call('GET', '/shift')).body.office_tz, (await call('GET', '/shift')).body.office_tz_from], ['America/Chicago', 'office']);
    assert.match((await call('PUT', '/settings', { office_location: 'x', office_location_tz: 'Nowhere/Land' })).body.error, /from the list/);
    // Typed by hand: the picked time zone is dropped and the city is looked up.
    await call('PUT', '/settings', { office_location: 'Kathmandu' });
    assert.equal(db.getSettings().office_location_tz, '');
    assert.equal((await call('GET', '/shift')).body.office_tz, 'Asia/Kathmandu');
    await call('PUT', '/settings', { office_location: 'Mumbai, India' });
    assert.equal(typeof shift.office_open, 'boolean');
    // In your office's time zone, every email waits for your office's hours, wherever the client is.
    assert.equal((await call('PUT', '/settings', { shift_by_recipient: '0' })).status, 200);
    const r2 = queue.enqueue({ contactIds: [person('f@kyoto.test', co('Kyoto Co', { location: 'Kyoto, Japan' }))], templateId: tpl, accountId: 'rotate' });
    assert.equal(r2.queued, 1);
    assert.equal(m('f@kyoto.test').recipient_tz, 'Asia/Kolkata');
    assert.ok(shift.zones.some((z) => z.tz === 'Asia/Tokyo' && typeof z.open === 'boolean' && z.next));
  } finally { server.close(); }
});

test('Send now: an email goes out outside sending hours too, at the usual pace', async () => {
  // Sending hours on one day only, two days from now: closed today.
  const day = String((new Date().getUTCDay() + 2) % 7);
  db.setSettings({ shift_timezone: 'UTC', shift_by_recipient: '0', shift_first_day: day, shift_last_day: day });
  const tpl = Number(db.run("INSERT INTO templates (name, subject, body) VALUES ('now','s','b')").lastInsertRowid);
  const person = (email) => Number(db.run('INSERT INTO contacts (email) VALUES (?)', email).lastInsertRowid);
  const waits = person('waits@later.test'), now = person('now@asap.test'), moved = person('moved@asap.test');
  const m = (email) => db.get('SELECT * FROM messages WHERE to_email = ?', email);

  assert.equal(queue.enqueue({ contactIds: [waits, moved], templateId: tpl, accountId: 'rotate' }).later, 2);
  const r = queue.enqueue({ contactIds: [now], templateId: tpl, accountId: 'rotate', anyTime: true });
  assert.deepEqual([r.queued, r.later], [1, 0], 'not held for sending hours');
  assert.equal(m('now@asap.test').any_time, 1);
  assert.ok(new Date(`${m('now@asap.test').scheduled_at.replace(' ', 'T')}Z`) <= new Date());

  // An email already waiting: Send now moves it up.
  assert.equal(queue.sendNow({ messageId: m('moved@asap.test').id }), 1);
  assert.equal(m('moved@asap.test').any_time, 1);
  assert.equal(queue.sendNow({ messageId: m('moved@asap.test').id + 1000 }), 0);

  // The worker tries the Send now emails (here the test mail server isn't there, so they're retried)
  // and leaves the other one waiting for sending hours.
  await queue.processQueue({ maxPerTick: 10 });
  assert.equal(m('waits@later.test').attempts, 0);
  assert.ok(new Date(`${m('waits@later.test').scheduled_at.replace(' ', 'T')}Z`) > new Date());
  assert.ok(m('now@asap.test').attempts + m('moved@asap.test').attempts >= 1, 'a Send now email was tried');
});
