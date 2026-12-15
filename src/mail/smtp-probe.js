// Asks a receiving mail server whether addresses exist, without sending anything: EHLO, MAIL FROM,
// one RCPT TO per address, then QUIT (never DATA). This is how email verifiers work. Every connection
// counts toward the server's mail-connection limit, shared with sending (see direct.js).
import net from 'node:net';
import { takeConnection } from './direct.js';

const TIMEOUT = 20_000;

/** One SMTP conversation. Returns a function that sends a line (or nothing) and waits for the full reply. */
function conversation(sock) {
  let buf = '';
  let waiting = null;
  const lines = [];
  const tryFinish = () => {
    if (!waiting) return;
    // A reply ends with a line "NNN text" (a "NNN-text" line means more follows).
    const end = lines.findIndex((l) => /^\d{3}(?: |$)/.test(l));
    if (end === -1) return;
    const reply = lines.splice(0, end + 1);
    const code = Number(reply[end].slice(0, 3));
    const { resolve } = waiting; waiting = null;
    resolve({ code, text: reply.map((l) => l.slice(4)).join(' ').trim() });
  };
  sock.on('data', (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) !== -1) { lines.push(buf.slice(0, i).replace(/\r$/, '')); buf = buf.slice(i + 1); }
    tryFinish();
  });
  const fail = (e) => { if (waiting) { const { reject } = waiting; waiting = null; reject(e); } };
  sock.on('error', fail);
  sock.on('close', () => fail(Object.assign(new Error('Connection closed'), { code: 'ECONNRESET' })));
  sock.setTimeout(TIMEOUT, () => { fail(Object.assign(new Error('No answer'), { code: 'ETIMEDOUT' })); sock.destroy(); });
  return (line) => new Promise((resolve, reject) => {
    waiting = { resolve, reject };
    if (line != null) sock.write(`${line}\r\n`);
    tryFinish();
  });
}

/**
 * Probe one mail server: { host, port }. rcpts: addresses on one domain (at most 6).
 * Returns { connected, greeting, results: [{ email, code, text }] }. Throws on a connection failure.
 */
export async function probe({ host, port = 25 }, rcpts, { helo = 'localhost', from = '' } = {}) {
  await takeConnection(65_000);
  const sock = net.connect({ host, port });
  const say = conversation(sock);
  try {
    await new Promise((resolve, reject) => {
      sock.once('connect', resolve);
      sock.once('error', reject);
      sock.setTimeout(TIMEOUT, () => reject(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' })));
    });
    const greeting = await say(null);
    if (greeting.code !== 220) return { connected: true, greeting, results: rcpts.map((email) => ({ email, code: greeting.code, text: greeting.text })) };
    let r = await say(`EHLO ${helo}`);
    if (r.code !== 250) r = await say(`HELO ${helo}`);
    r = await say(`MAIL FROM:<${from}>`);
    if (r.code !== 250) return { connected: true, greeting, results: rcpts.map((email) => ({ email, code: r.code, text: r.text })) };
    const results = [];
    for (const email of rcpts) {
      try {
        const a = await say(`RCPT TO:<${email}>`);
        results.push({ email, code: a.code, text: a.text });
        if (a.code === 421) break;   // the server is closing the conversation
      } catch (e) { break; }        // dropped mid-way: the rest stay unanswered
    }
    say('QUIT').catch(() => {});
    return { connected: true, greeting, results };
  } finally {
    setTimeout(() => sock.destroy(), 500).unref?.();
  }
}
