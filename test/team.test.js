import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kokal-team-'));
process.env.DATA_DIR = dir;
process.env.DB_PATH = path.join(dir, 'test.sqlite');
process.env.DISABLE_WORKERS = '1';
process.env.KOKAL_NO_DNS = '1';
process.env.PUBLIC_URL = 'https://crm.kokallogistics.com';
process.env.ADMIN_PASSWORD = '';

const received = [];
let smtp, server, base, db;

before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onData(stream, s, cb) {
      const chunks = [];
      stream.on('data', (c) => chunks.push(c));
      stream.on('end', async () => { received.push(await simpleParser(Buffer.concat(chunks))); cb(); });
    },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  const { createApp } = await import('../src/server.js');
  db = await import('../src/db.js');
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { (await import('../src/mail/sender.js')).closeTransports(); server?.close(); smtp?.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const api = async (method, url, body) => {
  const r = await fetch(`${base}/api${url}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${j.error}`);
  return j;
};
const waitFor = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); } return false; };

test('converted leads become active accounts and are assigned to account managers', async () => {
  await api('POST', '/accounts', {
    name: 'Ops', from_name: 'Kokal Ops', from_email: 'ops@kokallogistics.com', smtp_host: '127.0.0.1', smtp_port: smtp.server.address().port, smtp_secure: false,
  });
  const a = await api('POST', '/contacts', { email: 'olivia@northwind.io', first_name: 'Olivia', last_name: 'Bennett', title: 'Head of Procurement', company: 'Northwind Logistics' });
  const b = await api('POST', '/contacts', { email: 'tom@bluefin.health', first_name: 'Tom', last_name: 'Okafor', company: 'Bluefin Health' });
  const c = await api('POST', '/contacts', { email: 'sara@fjord.se', first_name: 'Sara', last_name: 'Lind', company: 'Fjord Analytics' });
  const d = await api('POST', '/contacts', { email: 'dev.patel@gmail.com', first_name: 'Dev', last_name: 'Patel' });

  // No account managers yet: conversion works, the account waits unassigned.
  let r = await api('PATCH', `/contacts/${a.id}`, { status: 'customer' });
  assert.equal(r.account.converted, true);
  assert.equal(r.account.manager, null);
  let co = await api('GET', `/companies/${r.account.company_id}`);
  assert.equal(co.stage, 'active');
  assert.ok(co.converted_at);

  // Adding the first manager picks up the queued account and emails a handover.
  const maya = await api('POST', '/team', { name: 'Maya Chen', email: 'maya@kokallogistics.com', capacity: 2 });
  assert.equal(maya.auto_assigned, 1);
  co = await api('GET', `/companies/${co.id}`);
  assert.equal(co.manager.name, 'Maya Chen');
  assert.ok(await waitFor(() => received.some((m) => m.to.text.includes('maya@'))), 'handover email delivered');
  const mail = received.find((m) => m.to.text.includes('maya@'));
  assert.equal(mail.subject, 'New account for you: Northwind Logistics');
  assert.match(mail.html, /olivia@northwind\.io/);
  assert.match(mail.html, /https:\/\/crm\.kokallogistics\.com\/#\/company\//);
  assert.equal(mail.from.value[0].address, 'ops@kokallogistics.com');

  // Least loaded: the new, empty manager gets the next account.
  const leo = await api('POST', '/team', { name: 'Leo Grant', email: 'leo@kokallogistics.com', capacity: 1 });
  r = await api('PATCH', `/contacts/${b.id}`, { status: 'customer' });
  assert.equal(r.account.manager.name, 'Leo Grant');

  // Leo is at capacity (1), so Maya gets the third.
  r = await api('PATCH', `/contacts/${c.id}`, { status: 'customer' });
  assert.equal(r.account.manager.name, 'Maya Chen');

  // Both full: a free-mail customer gets their own account record, unassigned.
  r = await api('PATCH', `/contacts/${d.id}`, { status: 'customer' });
  assert.equal(r.account.company_name, 'Dev Patel');
  assert.equal(r.account.manager, null);
  let team = await api('GET', '/team');
  assert.equal(team.accounts.length, 4);
  assert.equal(team.accounts.filter((x) => !x.account_manager_id).length, 1);

  // Raise Leo's capacity and auto-assign the queue.
  await api('PATCH', `/team/${leo.id}`, { capacity: 5 });
  assert.equal((await api('POST', '/team/auto-assign')).assigned, 1);

  // Manual reassignment and history.
  const bluefin = (await api('GET', '/companies?q=Bluefin')).items[0];
  assert.equal(bluefin.manager_name, 'Leo Grant');
  // A manual reassignment may exceed capacity (it's a deliberate choice); history keeps both.
  const moved = await api('POST', `/companies/${bluefin.id}/assign`, { member_id: maya.id });
  assert.equal(moved.member.name, 'Maya Chen');
  const hist = await api('GET', `/companies/${bluefin.id}`);
  assert.deepEqual(hist.assignments.map((x) => [x.member_name, !!x.ended_at]), [['Maya Chen', false], ['Leo Grant', true]]);

  // Deactivating a manager releases their accounts; with nobody else free they wait in the queue.
  const leoAccounts = db.all("SELECT id FROM companies WHERE account_manager_id = ? AND stage = 'active'", leo.id).length;
  assert.equal(leoAccounts, 1);
  const res = await api('PATCH', `/team/${leo.id}`, { active: false });
  assert.equal(res.released, 1);
  assert.equal(res.redistributed, 0);
  team = await api('GET', '/team');
  assert.equal(team.accounts.filter((x) => !x.account_manager_id).length, 1);

  // Round robin rule, churn and reactivation.
  await api('PUT', '/settings', { assignment_rule: 'round_robin' });
  const zoe = await api('POST', '/team', { name: 'Zoe Park', email: 'zoe@kokallogistics.com', capacity: 10 });
  const e = await api('POST', '/contacts', { email: 'ana@acme.co', first_name: 'Ana', company: 'Acme Co' });
  r = await api('PATCH', `/contacts/${e.id}`, { status: 'customer' });
  assert.ok(r.account.manager);
  await api('POST', `/companies/${r.account.company_id}/stage`, { stage: 'churned' });
  assert.equal((await api('GET', `/companies/${r.account.company_id}`)).stage, 'churned');
  assert.equal((await api('GET', '/companies?stage=churned')).total, 1);
  await api('POST', `/companies/${r.account.company_id}/stage`, { stage: 'active' });
  assert.equal((await api('GET', `/companies/${r.account.company_id}`)).stage, 'active');

  // Manual rule: conversion leaves the account in the queue.
  await api('PUT', '/settings', { assignment_rule: 'manual' });
  const f = await api('POST', '/contacts', { email: 'kim@zeta.io', first_name: 'Kim', company: 'Zeta' });
  r = await api('PATCH', `/contacts/${f.id}`, { status: 'customer' });
  assert.equal(r.account.manager, null);
  const conv = await api('POST', `/companies/${r.account.company_id}/convert`, { member_id: zoe.id });
  assert.equal(conv.member.name, 'Zoe Park');
  assert.equal((await api('GET', `/companies?manager=${zoe.id}&stage=active`)).items.some((x) => x.name === 'Zeta'), true);
});
