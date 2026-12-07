import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { simpleParser } from 'mailparser';
import { classify, findReturnDate, stripQuoted } from '../src/mail/classify.js';

const load = async (name) => simpleParser(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const run = async (name) => classify(await load(name), { ourAddresses: ['me@kokal.io'] });

test('out-of-office with return date and alternate contacts', async () => {
  const r = await run('ooo.eml');
  assert.equal(r.type, 'out_of_office');
  assert.equal(r.returnDate, '2026-12-19'); // "until Friday Dec 18" → back the 19th
  assert.deepEqual(r.alternates.map((a) => a.email), ['jane.doe@acme.com', 'sales@acme.com']);
  assert.equal(r.alternates[0].name, 'Jane Doe');
});

test('"back on" date is taken as the return date', async () => {
  const r = await run('leave.eml');
  assert.equal(r.type, 'out_of_office');
  assert.equal(r.returnDate, '2027-01-04');
});

test('left company → alternate contact', async () => {
  const r = await run('left.eml');
  assert.equal(r.type, 'left_company');
  assert.equal(r.alternates[0].email, 'sarah.connor@acme.com');
  assert.equal(r.alternates[0].name, 'Sarah Connor');
});

test('hard bounce DSN', async () => {
  const r = await run('bounce.eml');
  assert.equal(r.type, 'bounce');
  assert.equal(r.failedRecipient, 'nobody@acme.com');
  assert.equal(r.statusCode, '5.1.1');
});

test('blocked as spam', async () => {
  const r = await run('blocked.eml');
  assert.equal(r.type, 'blocked');
  assert.equal(r.failedRecipient, 'ceo@bigcorp.com');
});

test('delay notification is not a bounce', async () => {
  assert.equal((await run('delay.eml')).type, 'delayed');
});

test('human replies with sentiment; quoted text ignored', async () => {
  const pos = await run('reply.eml');
  assert.equal(pos.type, 'reply'); // "unsubscribe" only appears in quoted text
  assert.equal(pos.sentiment, 'positive');
  assert.equal((await run('negative.eml')).sentiment, 'negative');
  assert.equal((await run('human_back.eml')).sentiment, 'positive');
  assert.equal((await run('unsub.eml')).type, 'unsubscribe');
});

test('return date helpers', () => {
  const ref = new Date('2026-12-07T10:00:00Z');
  assert.equal(findReturnDate('I will return on 2026-12-14.', ref), '2026-12-14');
  assert.equal(findReturnDate('I am away through December 20.', ref), '2026-12-21');
  assert.equal(findReturnDate('Thanks for your message.', ref), null);
  assert.equal(stripQuoted('new text\n\n-----Original Message-----\nold'), 'new text');
});
