// imapflow for the demo: reads the simulated mailbox (a table in the demo database)
// so Kokal's real inbox poller, classifier and labelling run unchanged.
import { Buffer } from 'buffer';
import { all, get } from '../../src/db.js';

export class ImapFlow {
  constructor(opts = {}) { this.user = String(opts.auth?.user || '').toLowerCase(); this.host = opts.host; }
  on() { return this; }
  async connect() {
    await new Promise((r) => setTimeout(r, 150));
    if (!this.host) throw Object.assign(new Error('Missing IMAP host'), { responseText: 'Missing IMAP host' });
  }
  async mailboxOpen() {
    const r = get('SELECT COUNT(*) n, MAX(id) m FROM demo_mailbox WHERE mailbox = ?', this.user);
    return { uidValidity: 1, uidNext: (r.m || 0) + 1, exists: r.n };
  }
  async search() { return all('SELECT id FROM demo_mailbox WHERE mailbox = ? ORDER BY id', this.user).map((r) => r.id); }
  async *fetch(range) {
    let rows;
    if (Array.isArray(range)) rows = all(`SELECT id, raw FROM demo_mailbox WHERE mailbox = ? AND id IN (${range.map(Number).join(',') || 0}) ORDER BY id`, this.user);
    else rows = all('SELECT id, raw FROM demo_mailbox WHERE mailbox = ? AND id >= ? ORDER BY id', this.user, Number(String(range).split(':')[0]) || 1);
    for (const r of rows) yield { uid: r.id, source: Buffer.from(r.raw, 'utf8') };
  }
  async logout() {}
}
export default { ImapFlow };
