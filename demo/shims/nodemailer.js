// nodemailer for the demo: nothing leaves the browser. Every message is handed to the
// recipient simulator (demo/sim.js), which may accept it, reject it with a real-looking
// SMTP error, or later drop a reply / auto-reply / bounce into the simulated mailbox.
const addr = (v) => {
  const s = typeof v === 'object' && v ? (v.address || '') : String(v || '');
  return (s.match(/<([^>]+)>/)?.[1] || s).trim().toLowerCase();
};

function createTransport(opts = {}) {
  return {
    async verify() {
      await new Promise((r) => setTimeout(r, 400));
      if (!opts.host) throw Object.assign(new Error('Missing SMTP host'), { code: 'EDNS' });
      if (opts.auth && !opts.auth.pass) throw Object.assign(new Error('535 5.7.8 Authentication failed: password missing'), { responseCode: 535, response: '535 5.7.8 Authentication failed' });
      return true;
    },
    async sendMail(mail) {
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 200));
      const to = [].concat(mail.to || []).map(addr).filter(Boolean);
      const sim = globalThis.__kokalDemo;
      const info = sim ? await sim.onSend({ ...mail, toList: to, fromAddr: addr(mail.from), replyAddr: addr(mail.replyTo), envelopeFrom: addr(mail.envelope?.from), mailbox: (opts.auth?.user || addr(mail.from)).toLowerCase() }) : null;
      return info || { messageId: mail.messageId, accepted: to, rejected: [], response: '250 2.0.0 OK (demo)' };
    },
    close() {},
  };
}
export default { createTransport };
export { createTransport };
